import { parseHttpRange } from './range-parser.util';

describe('parseHttpRange', () => {
  const fileSize = 1000;
  const maxChunk = 250;

  it('parses an explicit bounded range', () => {
    expect(parseHttpRange('bytes=0-99', fileSize, maxChunk)).toEqual({
      start: 0,
      end: 99,
    });
  });

  it('clamps explicit end past EOF to fileSize - 1', () => {
    expect(parseHttpRange('bytes=900-5000', fileSize, maxChunk)).toEqual({
      start: 900,
      end: 999,
    });
  });

  it('clamps open-ended ranges to maxChunkSize', () => {
    expect(parseHttpRange('bytes=100-', fileSize, maxChunk)).toEqual({
      start: 100,
      end: 349,
    });
  });

  it('clamps open-ended ranges near EOF to fileSize - 1', () => {
    expect(parseHttpRange('bytes=900-', fileSize, maxChunk)).toEqual({
      start: 900,
      end: 999,
    });
  });

  it('parses suffix byte ranges', () => {
    expect(parseHttpRange('bytes=-150', fileSize, maxChunk)).toEqual({
      start: 850,
      end: 999,
    });
    expect(parseHttpRange('bytes=-5000', fileSize, maxChunk)).toEqual({
      start: 0,
      end: 999,
    });
  });

  it.each([
    'items=0-10',
    'bytes=-',
    'bytes=0-10, 20-30',
    'bytes=500-100',
    'bytes=1000-',
    'bytes=1000-1010',
    'bytes=-0',
    'bytes=abc-def',
  ])('returns null for invalid or unsatisfiable range %s', (header) => {
    expect(parseHttpRange(header, fileSize, maxChunk)).toBeNull();
  });

  it('returns null when fileSize is zero or negative', () => {
    expect(parseHttpRange('bytes=0-10', 0, maxChunk)).toBeNull();
  });
});
