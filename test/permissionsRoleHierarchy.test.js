'use strict';

jest.mock('../src/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));

const { hasRole } = require('../src/middleware/permissions');

describe('hasRole (#832 deny by default for unknown roles)', () => {
  test('denies a role that is not in the role hierarchy', () => {
    expect(hasRole('totally-made-up-role', ['user'])).toBe(false);
  });

  test('denies prototype-pollution-shaped roles', () => {
    expect(hasRole('__proto__', ['user'])).toBe(false);
    expect(hasRole('constructor', ['user'])).toBe(false);
  });

  test('still allows a recognized role that satisfies the requirement', () => {
    expect(hasRole('admin', ['user'])).toBe(true);
    expect(hasRole('user', ['user'])).toBe(true);
  });

  test('denies a recognized role that does not satisfy the requirement', () => {
    expect(hasRole('user', ['admin'])).toBe(false);
  });
});
