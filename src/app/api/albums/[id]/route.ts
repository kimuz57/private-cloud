import { z } from 'zod';
import { prisma } from '@/lib/db';
import {
  AuthError,
  getVisibilityScopeWhere,
  requireAuth,
  requireWriteAccess,
} from '@/lib/auth/guards';
import { assertValidUuid } from '@/lib/media/access';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

type RouteContext = {
  params: Promise<{ id: string }>;
};

const updateAlbumSchema = z.object({
  name: z.string().trim().min(1, 'Album name cannot be empty').max(120).optional(),
  description: z.string().trim().max(500).optional().nullable(),
  coverMediaId: z.string().uuid().optional().nullable(),
});

export async function GET(_request: Request, context: RouteContext) {
  try {
    const auth = await requireAuth();
    const { id } = await context.params;
    assertValidUuid(id);

    const album = await prisma.album.findFirst({
      where: {
        id,
        ...getVisibilityScopeWhere(auth.user.role),
      },
      select: {
        id: true,
        name: true,
        description: true,
        visibilityScope: true,
        coverMediaId: true,
        createdAt: true,
        updatedAt: true,
        items: {
          where: { media: { deletedAt: null } },
          select: { mediaId: true },
        },
      },
    });

    if (!album) {
      throw new AuthError(404, 'ALBUM_NOT_FOUND', 'Album not found');
    }

    return jsonOk({
      album: {
        id: album.id,
        name: album.name,
        description: album.description,
        visibilityScope: album.visibilityScope,
        coverMediaId: album.coverMediaId,
        mediaCount: album.items.length,
        createdAt: album.createdAt.toISOString(),
        updatedAt: album.updatedAt.toISOString(),
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const auth = await requireAuth();
    requireWriteAccess(auth);

    const { id } = await context.params;
    assertValidUuid(id);

    const body = await request.json().catch(() => null);
    const parsed = updateAlbumSchema.parse(body);

    const existing = await prisma.album.findFirst({
      where: {
        id,
        ...getVisibilityScopeWhere(auth.user.role),
      },
      select: { id: true, visibilityScope: true },
    });

    if (!existing) {
      throw new AuthError(404, 'ALBUM_NOT_FOUND', 'Album not found');
    }

    if (parsed.coverMediaId) {
      const validCover = await prisma.media.findFirst({
        where: {
          id: parsed.coverMediaId,
          visibilityScope: existing.visibilityScope,
          deletedAt: null,
        },
        select: { id: true },
      });
      if (!validCover) {
        return jsonError(404, 'MEDIA_NOT_FOUND', 'Cover media not found in this album scope');
      }
    }

    const updated = await prisma.album.update({
      where: { id: existing.id },
      data: {
        ...(parsed.name !== undefined ? { name: parsed.name } : {}),
        ...(parsed.description !== undefined ? { description: parsed.description || null } : {}),
        ...(parsed.coverMediaId !== undefined ? { coverMediaId: parsed.coverMediaId } : {}),
      },
      select: {
        id: true,
        name: true,
        description: true,
        visibilityScope: true,
        coverMediaId: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    await writeAuditLog({
      userId: auth.user.id,
      action: 'ALBUM_UPDATED',
      ipAddress: getClientIp(request.headers),
      userAgent: getClientUserAgent(request.headers),
      metadata: { albumId: updated.id, name: updated.name },
    });

    return jsonOk({
      album: {
        ...updated,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const auth = await requireAuth();
    requireWriteAccess(auth);

    const { id } = await context.params;
    assertValidUuid(id);

    const existing = await prisma.album.findFirst({
      where: {
        id,
        ...getVisibilityScopeWhere(auth.user.role),
      },
      select: { id: true, name: true },
    });

    if (!existing) {
      throw new AuthError(404, 'ALBUM_NOT_FOUND', 'Album not found');
    }

    await prisma.album.delete({ where: { id: existing.id } });

    await writeAuditLog({
      userId: auth.user.id,
      action: 'ALBUM_DELETED',
      ipAddress: getClientIp(request.headers),
      userAgent: getClientUserAgent(request.headers),
      metadata: { albumId: existing.id, name: existing.name },
    });

    return jsonOk({ status: 'DELETED', albumId: existing.id });
  } catch (err) {
    return handleApiError(err);
  }
}
