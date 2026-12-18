'use strict';

const {
  normalizeLocaleTag,
  registerLocale,
} = require('../src/email/locales');

describe('email locale registration', () => {
  test('accepts language and language-region tags', () => {
    expect(normalizeLocaleTag('fr')).toBe('fr');
    expect(normalizeLocaleTag('fr-CA')).toBe('fr-ca');
  });

  test('rejects malformed locale tags', () => {
    expect(() => normalizeLocaleTag('english')).toThrow(/Invalid locale tag/);
    expect(() => normalizeLocaleTag('fr_ca')).toThrow(/Invalid locale tag/);
    expect(() => normalizeLocaleTag('fr-')).toThrow(/Invalid locale tag/);
  });

  test('rejects malformed tags before registering a locale', () => {
    expect(() => registerLocale('not a locale', {})).toThrow(/Invalid locale tag/);
  });
});
