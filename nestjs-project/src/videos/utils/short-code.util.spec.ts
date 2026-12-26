import { generateShortCode, SHORT_CODE_LENGTH } from './short-code.util';

describe('generateShortCode', () => {
  it('generates an 11-character URL-safe code by default', () => {
    const code = generateShortCode();

    expect(code).toHaveLength(SHORT_CODE_LENGTH);
    expect(code).toMatch(/^[A-Za-z0-9_-]{11}$/);
  });

  it('supports custom lengths', () => {
    const code = generateShortCode(16);

    expect(code).toHaveLength(16);
    expect(code).toMatch(/^[A-Za-z0-9_-]{16}$/);
  });

  it('produces unique values across a batch of 1000 samples', () => {
    const samples = new Set(
      Array.from({ length: 1000 }, () => generateShortCode()),
    );

    expect(samples.size).toBe(1000);
  });
});
