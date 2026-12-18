'use strict';

const { createCacheMock } = require('./helpers/cacheMock');
const mockHelper = createCacheMock();
const { redis } = mockHelper;

jest.mock('../src/services/cache', () => mockHelper.cacheMock);
jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const apiKeys = require('../src/services/apiKeys');

// #849
describe('API keys are hashed at rest', () => {
  test('the plaintext key is never written to storage', async () => {
    const { api_key: apiKey, key } = await apiKeys.createKey({ label: 'test' });

    const written = redis.set.mock.calls.map((args) => args.map(String).join('|')).join('\n');
    expect(written).not.toContain(apiKey);
    expect(written).toContain(apiKeys.hashApiKey(apiKey));
    expect(JSON.stringify(key)).not.toContain(apiKey);
    expect(key.key_hash).toBeUndefined();
  });

  test('stores only a short prefix alongside the hash', async () => {
    const { api_key: apiKey } = await apiKeys.createKey({ label: 'prefix' });
    const record = JSON.parse(
      redis.set.mock.calls.map((a) => a[1]).filter((v) => typeof v === 'string' && v.startsWith('{')).pop(),
    );
    expect(record.key_prefix).toBe(apiKey.slice(0, 8));
    expect(record.key_hash).toBe(apiKeys.hashApiKey(apiKey));
  });
});
