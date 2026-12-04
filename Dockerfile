# syntax=docker/dockerfile:1.7

# ==============================================================================
# Stage 1: Base runtime (Debian Bookworm Slim + ffmpeg/ffprobe + libvips + tini)
# Uses Debian glibc for rock-solid sharp, argon2id, Prisma, and ffmpeg binaries.
# ==============================================================================
FROM node:22-bookworm-slim AS base-runtime

ENV NEXT_TELEMETRY_DISABLED=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    ffmpeg \
    libvips42 \
    openssl \
    tini \
  && rm -rf /var/lib/apt/lists/*

# Create deterministic non-root user (UID/GID 1001) so Linux host storage
# volume ownership (`chown -R 1001:1001 /var/data/private-cloud`) matches cleanly.
RUN groupadd --system --gid 1001 nodejs \
  && useradd --system --uid 1001 --gid nodejs --home /app --shell /usr/sbin/nologin nextjs \
  && mkdir -p /app /app/storage \
  && chown -R nextjs:nodejs /app

WORKDIR /app

# ==============================================================================
# Stage 2: Dependencies installer (includes native build tools for argon2/sharp)
# ==============================================================================
FROM node:22-bookworm-slim AS deps

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    openssl \
    python3 \
    make \
    g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY prisma ./prisma

RUN --mount=type=cache,id=pmcloud-npm-cache,target=/root/.npm \
    npm ci && npx prisma generate

# ==============================================================================
# Stage 3: Next.js standalone builder
# ==============================================================================
FROM deps AS builder

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

COPY . .

# Dummy build-time placeholder only; real secrets are injected exclusively at runtime
RUN --mount=type=cache,id=pmcloud-next-cache,target=/app/.next/cache \
    DATABASE_URL="postgresql://build:build@127.0.0.1:5432/build" \
    APP_ENCRYPTION_KEY="0000000000000000000000000000000000000000000000000000000000000000" \
    npm run build

# ==============================================================================
# Stage 4: Background Media Worker + Admin CLI runtime (`target: worker`)
# Runs ffmpeg video transcoding (concurrency=1), 30-day Trash auto-purge,
# Prisma migrations (`prisma migrate deploy`), and `scripts/create-user.ts`.
# ==============================================================================
FROM base-runtime AS worker

ENV NODE_ENV=production
ENV STORAGE_ROOT=/app/storage

COPY --from=deps --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --chown=nextjs:nodejs package.json package-lock.json tsconfig.json ./
COPY --chown=nextjs:nodejs prisma ./prisma
COPY --chown=nextjs:nodejs src ./src
COPY --chown=nextjs:nodejs scripts ./scripts

USER nextjs

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["npx", "tsx", "src/worker/index.ts"]

# ==============================================================================
# Stage 5: Production Next.js Standalone Web Server (`target: web` — default)
# Minimal surface area, non-root `nextjs` user, zero source/devDependencies.
# ==============================================================================
FROM base-runtime AS web

ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
ENV STORAGE_ROOT=/app/storage

COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/prisma/schema.prisma ./prisma/schema.prisma

USER nextjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.js"]
