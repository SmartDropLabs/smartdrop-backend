'use strict';

jest.mock('../src/config', () => ({ redis: { url: 'redis://localhost:6379' } }));
jest.mock('ioredis', () => jest.fn(() => ({ on: jest.fn(), status: 'ready' })));
jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { namespacedKey } = require('../src/services/cache');

// #851
describe('namespacedKey', () => {
  test('prefixes keys with their namespace', () => {
    expect(namespacedKey('price', 'XLM')).toBe('price:XLM');
    expect(namespacedKey('user', 42, 'profile')).toBe('user:42:profile');
  });

  test('same id in different namespaces does not collide', () => {
    expect(namespacedKey('price', '1')).not.toBe(namespacedKey('user', '1'));
  });

  test('rejects an invalid namespace or empty key', () => {
    expect(() => namespacedKey('', 'x')).toThrow();
    expect(() => namespacedKey('bad ns', 'x')).toThrow();
    expect(() => namespacedKey('price')).toThrow();
  });
});
