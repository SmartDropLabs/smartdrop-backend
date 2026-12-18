'use strict';

const AppError = require('../src/errors/AppError');
const {
  getTemplateVersion,
  registerTemplateVersion,
} = require('../src/email/templateRegistry');

describe('email template registry errors', () => {
  test('uses a coded 500 error for an unknown template', () => {
    expect(() => getTemplateVersion('missing-template-for-test')).toThrow(AppError);
    try {
      getTemplateVersion('missing-template-for-test');
    } catch (error) {
      expect(error.code).toBe('EMAIL_TEMPLATE_MISSING');
      expect(error.statusCode).toBe(500);
    }
  });

  test('uses the same coded error for an unknown version', () => {
    const name = 'versioned-template-for-test';
    registerTemplateVersion(name, 1, { subject: 'Subject' });
    expect(() => getTemplateVersion(name, 2)).toThrow(AppError);
    expect(() => getTemplateVersion(name, 2)).toThrow(/has no version 2/);
  });
});
