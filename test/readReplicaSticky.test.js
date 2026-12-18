'use strict';

jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
const { ReadReplicaRouter } = require('../src/database/readReplicas');

// #797
describe('read replica read-your-writes', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function make() {
    const router = new ReadReplicaRouter({ primary: {}, replicas: [{}], primaryStickyMs: 1000 });
    router.primary = { name: 'primary' };
    router.replicas = [{ name: 'replica' }];
    return router;
  }

  it('routes reads to the primary right after a write', () => {
    const router = make();
    router.markWrite();
    expect(router.getReplica().name).toBe('primary');
  });

  it('returns to replicas once the sticky window passes', () => {
    const router = make();
    router.markWrite();
    jest.advanceTimersByTime(1500);
    expect(router.getReplica().name).toBe('replica');
  });
});
