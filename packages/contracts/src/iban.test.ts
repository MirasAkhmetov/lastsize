import { describe, expect, it } from 'vitest';
import { isValidKzIban, normalizeIban } from './iban.js';

describe('isValidKzIban', () => {
  it('accepts a valid Kazakh IBAN with or without spaces', () => {
    expect(isValidKzIban('KZ86125KZT5004100100')).toBe(true);
    expect(isValidKzIban('kz86 125K ZT50 0410 0100')).toBe(true);
    expect(normalizeIban('kz86 125K ZT50 0410 0100')).toBe('KZ86125KZT5004100100');
  });

  it('rejects wrong check digits, length or country', () => {
    expect(isValidKzIban('KZ87125KZT5004100100')).toBe(false);
    expect(isValidKzIban('KZ86125KZT500410010')).toBe(false);
    expect(isValidKzIban('DE89370400440532013000')).toBe(false);
  });
});
