'use strict';

const { buildCookieOptions } = require('../auth/cookies');

// #792
describe('cookie flags', () => {
  it('is HttpOnly by default', () => {
    expect(buildCookieOptions({}).httpOnly).toBe(true);
  });

  it('keeps Lax and Strict', () => {
    expect(buildCookieOptions({ sameSite: 'Lax' }).sameSite).toBe('Lax');
    expect(buildCookieOptions({ sameSite: 'strict' }).sameSite).toBe('strict');
  });

  it('refuses SameSite=None and unknown values', () => {
    expect(buildCookieOptions({ sameSite: 'None' }).sameSite).toBe('Strict');
    expect(buildCookieOptions({ sameSite: 'bogus' }).sameSite).toBe('Strict');
  });
});
