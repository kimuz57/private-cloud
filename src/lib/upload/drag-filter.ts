/**
 * Distinguishes real OS file drags (Finder, Windows Explorer, iPadOS Files/Photos)
 * from accidental in-page DOM/image drags (especially iPadOS Safari lifting <img>
 * thumbnails as synthetic `thumb.webp` Files).
 */

export interface DragDataLike {
  types?: ArrayLike<string> | null;
  getData?: (format: string) => string;
}

export function isExternalFileDrag(
  dataTransfer: DragDataLike | null | undefined,
  isInternalDrag: boolean
): boolean {
  if (isInternalDrag || !dataTransfer?.types) {
    return false;
  }

  const types = Array.from(dataTransfer.types);
  if (!types.includes('Files')) {
    return false;
  }

  // Dragging rendered DOM elements (such as an <img> thumbnail) includes text/html;
  // dragging files from the OS file manager or Photos app does not.
  if (types.includes('text/html')) {
    return false;
  }

  return true;
}

export function isInternalMediaDrop(
  dataTransfer: DragDataLike | null | undefined,
  currentOrigin: string
): boolean {
  if (!dataTransfer?.getData) {
    return false;
  }

  const normalizedOrigin = currentOrigin.replace(/\/+$/, '');
  const apiPrefix = `${normalizedOrigin}/api/media/`;

  const candidates = [
    safeGetData(dataTransfer, 'text/uri-list'),
    safeGetData(dataTransfer, 'text/html'),
    safeGetData(dataTransfer, 'text/plain'),
  ];

  return candidates.some(
    (value) => value.includes(apiPrefix) || value.includes('/api/media/')
  );
}

function safeGetData(dataTransfer: DragDataLike, format: string): string {
  try {
    return dataTransfer.getData?.(format) ?? '';
  } catch {
    return '';
  }
}
