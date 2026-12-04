#!/usr/bin/env bash
set -euo pipefail

# Resolve real project directory even when invoked via symlink (e.g. /usr/local/bin/deploy_cloud)
APP_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
TARGET="${1:-all}"

echo ">>> 1. Entering project directory ($APP_DIR)..."
cd "$APP_DIR"

if [ ! -f .env ]; then
  echo "ERROR: .env not found in $APP_DIR" >&2
  exit 1
fi

echo ">>> 2. Pulling latest code from origin/main..."
git fetch origin
git reset --hard origin/main

if [ "$TARGET" = "web" ]; then
  echo ">>> 3. Rebuilding and restarting web container only..."
  docker compose up -d --build web
else
  echo ">>> 3. Rebuilding and restarting web + worker containers..."
  docker compose up -d --build

  echo ">>> 4. Running Prisma database migrations..."
  docker compose exec -T worker npx prisma migrate deploy
fi

echo ">>> 5. Cleaning up old unused Docker images..."
docker image prune -f

echo ">>> 6. Verifying container status & health..."
docker compose ps
HOST_PORT="$(grep -E '^HOST_PORT=' .env | tail -n 1 | cut -d '=' -f2 | tr -d '"' | tr -d "'" | tr -d '\r' || true)"
HOST_PORT="${HOST_PORT:-3004}"

for _ in $(seq 1 15); do
  if HEALTH="$(curl -fsS "http://127.0.0.1:${HOST_PORT}/api/health" 2>/dev/null)"; then
    echo "$HEALTH"
    echo ">>> Deploy Private Cloud Completed! <<<"
    exit 0
  fi
  sleep 2
done

echo "ERROR: Health check failed after 30s on http://127.0.0.1:${HOST_PORT}/api/health" >&2
docker compose logs --tail=30 web
exit 1
