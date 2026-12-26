export interface ByteRange {
  start: number;
  end: number;
}

/**
 * Parses a single HTTP Range header (`bytes=start-end`, `bytes=start-`, or `bytes=-suffix`).
 * Returns `null` when the header is malformed, multi-range, reversed, or out of bounds.
 * Open-ended ranges (`bytes=start-`) are clamped to `maxChunkSize` bytes for progressive playback.
 */
export function parseHttpRange(
  rangeHeader: string,
  fileSize: number,
  maxChunkSize: number,
): ByteRange | null {
  if (fileSize <= 0 || maxChunkSize <= 0) {
    return null;
  }

  const trimmed = rangeHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/.exec(trimmed);
  if (!match) {
    return null;
  }

  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') {
    return null;
  }

  if (rawStart === '') {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return null;
    }

    const start = Math.max(0, fileSize - suffixLength);
    return { start, end: fileSize - 1 };
  }

  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start < 0 || start >= fileSize) {
    return null;
  }

  if (rawEnd === '') {
    const end = Math.min(start + maxChunkSize - 1, fileSize - 1);
    return { start, end };
  }

  const end = Number(rawEnd);
  if (!Number.isSafeInteger(end) || end < start) {
    return null;
  }

  return {
    start,
    end: Math.min(end, fileSize - 1),
  };
}
