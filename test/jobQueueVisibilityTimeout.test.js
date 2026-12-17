'use strict';

// #812 — a job must become visible again (re-queued) if the worker that
// picked it up crashes before removing it from the processing list.
jest.mock('../src/services/cache', () => ({
  getClient: jest.fn(),
}));

const cache = require('../src/services/cache');
const jobQueue = require('../src/services/jobQueue');

function fakeRedis(initial = {}) {
  const lists = new Map(Object.entries(initial.lists || {}));
  const hashes = new Map(Object.entries(initial.hashes || {}).map(([k, v]) => [k, new Map(Object.entries(v))]));

  return {
    lrange: jest.fn(async (key) => [...(lists.get(key) || [])]),
    lrem: jest.fn(async (key, _count, value) => {
      const list = lists.get(key) || [];
      const idx = list.indexOf(value);
      if (idx === -1) return 0;
      list.splice(idx, 1);
      lists.set(key, list);
      return 1;
    }),
    lpush: jest.fn(async (key, value) => {
      const list = lists.get(key) || [];
      list.unshift(value);
      lists.set(key, list);
      return list.length;
    }),
    hset: jest.fn(async (key, field, value) => {
      const hash = hashes.get(key) || new Map();
      hash.set(field, value);
      hashes.set(key, hash);
      return 1;
    }),
    hget: jest.fn(async (key, field) => (hashes.get(key) || new Map()).get(field) ?? null),
    hdel: jest.fn(async (key, field) => {
      const hash = hashes.get(key);
      if (!hash) return 0;
      return hash.delete(field) ? 1 : 0;
    }),
    _lists: lists,
    _hashes: hashes,
  };
}

describe('JobQueue — processing visibility timeout (#812)', () => {
  it('re-queues a job stuck in the processing list past the timeout', async () => {
    const staleJob = JSON.stringify({ id: 'job_stale', type: 'x', data: {} });
    const redis = fakeRedis({
      lists: { 'jobs:processing': [staleJob] },
      hashes: { 'jobs:processing:meta': { [staleJob]: String(Date.now() - 10 * 60 * 1000) } },
    });
    cache.getClient.mockReturnValue(redis);

    await jobQueue._recoverStaleJobs();

    expect(redis.lrem).toHaveBeenCalledWith('jobs:processing', 1, staleJob);
    expect(redis.lpush).toHaveBeenCalledWith('jobs:queue', staleJob);
    expect(redis.hdel).toHaveBeenCalledWith('jobs:processing:meta', staleJob);
  });

  it('leaves a recently-claimed job alone', async () => {
    const freshJob = JSON.stringify({ id: 'job_fresh', type: 'x', data: {} });
    const redis = fakeRedis({
      lists: { 'jobs:processing': [freshJob] },
      hashes: { 'jobs:processing:meta': { [freshJob]: String(Date.now()) } },
    });
    cache.getClient.mockReturnValue(redis);

    await jobQueue._recoverStaleJobs();

    expect(redis.lpush).not.toHaveBeenCalled();
  });
});
