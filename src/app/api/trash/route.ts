import { prisma } from '@/lib/db';
import { getVisibilityScopeWhere, requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { computeTrashRetention, type TrashedMediaDTO } from '@/lib/media/trash';
import { handleApiError, jsonOk } from '@/lib/http/responses';

export async function GET() {
  try {
    const auth = await requireAuth();
    // DEMO accounts cannot inspect Trash
    requireWriteAccess(auth);

    const rows = await prisma.media.findMany({
      where: {
        ...getVisibilityScopeWhere(auth.user.role),
        deletedAt: { not: null },
      },
      orderBy: { deletedAt: 'desc' },
      select: {
        id: true,
        visibilityScope: true,
        type: true,
        mimeType: true,
        originalName: true,
        sizeBytes: true,
        width: true,
        height: true,
        durationSec: true,
        takenAt: true,
        deletedAt: true,
        thumbKey: true,
      },
    });

    const now = new Date();
    let totalBytes = BigInt(0);

    const items: TrashedMediaDTO[] = rows.map((row) => {
      totalBytes += row.sizeBytes;
      const deletedAt = row.deletedAt!;
      const retention = computeTrashRetention(deletedAt, now);

      return {
        id: row.id,
        visibilityScope: row.visibilityScope,
        type: row.type,
        mimeType: row.mimeType,
        originalName: row.originalName,
        sizeBytes: row.sizeBytes.toString(),
        width: row.width,
        height: row.height,
        durationSec: row.durationSec,
        takenAt: row.takenAt.toISOString(),
        deletedAt: deletedAt.toISOString(),
        expiresAt: retention.expiresAt.toISOString(),
        daysRemaining: retention.daysRemaining,
        hasThumb: Boolean(row.thumbKey),
      };
    });

    return jsonOk({
      items,
      totalBytes: totalBytes.toString(),
    });
  } catch (err) {
    return handleApiError(err);
  }
}
