import { generatePublicId } from './public-id.util';

describe('generatePublicId', () => {
  it('produces an 11-char url-safe id by default', () => {
    const id = generatePublicId();
    expect(id).toHaveLength(11);
    expect(id).toMatch(/^[0-9A-Za-z]+$/);
  });

  it('honors a custom length', () => {
    expect(generatePublicId(16)).toHaveLength(16);
  });

  it('is practically collision-free across many draws', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 10000; i++) {
      ids.add(generatePublicId());
    }
    expect(ids.size).toBe(10000);
  });
});
