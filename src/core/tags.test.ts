import { describe, expect, it } from 'vitest';
import { normalizeTag, standardizeTags } from './tags.js';

describe('tags', () => {
  it('are lower case, without accents, folders or spaces', () => {
    expect(normalizeTag('  Imóvel Rural ')).toBe('imovel-rural');
    expect(normalizeTag('plans/2027')).toBe('plans-2027');
  });

  it('reuse the spelling in use, including plurals', () => {
    expect(standardizeTags(['Viagens', 'decisões'], ['viagem', 'decisao'])).toEqual([
      'viagem',
      'decisao',
    ]);
  });

  it('drop duplicates and empty values', () => {
    expect(standardizeTags(['Braga', 'braga', '///'], [])).toEqual(['braga']);
  });
});
