import { parseRangeHeader } from './range.util';

describe('parseRangeHeader', () => {
  const size = 1000;

  it('returns null when there is no header', () => {
    expect(parseRangeHeader(undefined, size)).toBeNull();
  });

  it('parses a closed range', () => {
    expect(parseRangeHeader('bytes=0-499', size)).toEqual({
      start: 0,
      end: 499,
    });
  });

  it('parses an open-ended range to the last byte', () => {
    expect(parseRangeHeader('bytes=500-', size)).toEqual({
      start: 500,
      end: 999,
    });
  });

  it('parses a suffix range (last N bytes)', () => {
    expect(parseRangeHeader('bytes=-100', size)).toEqual({
      start: 900,
      end: 999,
    });
  });

  it('clamps an oversized suffix to the start of the file', () => {
    expect(parseRangeHeader('bytes=-5000', size)).toEqual({
      start: 0,
      end: 999,
    });
  });

  it('rejects a start beyond the end of the file', () => {
    expect(parseRangeHeader('bytes=1000-1200', size)).toBeNull();
  });

  it('rejects an inverted range', () => {
    expect(parseRangeHeader('bytes=500-100', size)).toBeNull();
  });

  it('rejects a malformed header', () => {
    expect(parseRangeHeader('kilobytes=0-10', size)).toBeNull();
    expect(parseRangeHeader('bytes=abc', size)).toBeNull();
    expect(parseRangeHeader('bytes=-', size)).toBeNull();
  });
});
