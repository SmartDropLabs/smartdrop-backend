'use strict';

// Read at load time, so set before requiring dbCache.
process.env.DB_CACHE_MAX_BYTES = '100';

jest.mock('../src/services/cache', () => ({
  del: jest.fn(async () => 1),
  fetchWithLock: jest.fn(async (key, fn) => fn()),
}));
jest.mock('../src/logger', () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const cache = require('../src/services/cache');
const dbCache = require('../src/services/dbCache');

// #852
describe('dbCache size-aware eviction', () => {
  test('evicts oldest entries once the byte budget is exceeded', async () => {
    const big = async () => 'x'.repeat(60); // ~62 bytes as JSON

    await dbCache.cachedQuery('SELECT a', [], { executor: big });
    await dbCache.cachedQuery('SELECT b', [], { executor: big });

    expect(cache.del).toHaveBeenCalledWith(dbCache.generateCacheKey('SELECT a', []));
    expect(dbCache.getTrackedKeyCount()).toBe(1);
    expect(dbCache.getTrackedBytes()).toBeLessThanOrEqual(100);
  });
});
