export interface ByteRange {
  start: number;
  end: number;
}

/**
 * Parses a single HTTP `Range` header against a known object size.
 *
 * Supports `bytes=start-end`, `bytes=start-` (open-ended) and `bytes=-suffix`
 * (last N bytes). Returns `null` when the header is absent, malformed, or
 * unsatisfiable — the caller decides between a full 200 and a 416.
 */
export function parseRangeHeader(
  header: string | undefined,
  size: number,
): ByteRange | null {
  if (!header) return null;

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;

  const [, startRaw, endRaw] = match;
  if (startRaw === '' && endRaw === '') return null;

  let start: number;
  let end: number;

  if (startRaw === '') {
    const suffix = parseInt(endRaw, 10);
    if (suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = parseInt(startRaw, 10);
    end = endRaw === '' ? size - 1 : parseInt(endRaw, 10);
  }

  if (start < 0 || end < start || end >= size) return null;
  return { start, end };
}
