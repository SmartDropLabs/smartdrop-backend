'use strict';

const { translate, getMissingTranslations } = require('../services/i18n');

// #855
describe('i18n fallback chain', () => {
  it('falls back from a regional locale to its base language', () => {
    expect(translate('NOT_FOUND', 'fr-CA')).toBe("La ressource n'existe pas");
  });

  it('falls back to English for an unknown locale and tracks it as missing', () => {
    expect(translate('NOT_FOUND', 'xx')).toBe('Resource does not exist');
    expect(getMissingTranslations()).toEqual(
      expect.arrayContaining([{ locale: 'xx', key: 'NOT_FOUND' }]),
    );
  });
});
