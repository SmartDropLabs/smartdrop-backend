'use strict';

// #814 — skip the refresh tick when every source circuit is open.
let mockTick;
jest.mock('node-cron', () => ({
  schedule: jest.fn((expr, fn) => {
    mockTick = fn;
    return { stop: jest.fn() };
  }),
}));
const mockRefreshAll = jest.fn().mockResolvedValue({});
const mockCircuitStates = jest.fn();
jest.mock('../src/services/priceOracle', () => ({
  refreshAllCachedPrices: (...a) => mockRefreshAll(...a),
  getSourceCircuitStates: (...a) => mockCircuitStates(...a),
}));
jest.mock('../src/services/alerts', () => ({ evaluateAll: jest.fn().mockResolvedValue() }));
jest.mock('../src/ws/PriceSubscriptionManager', () => ({ notifyPriceUpdates: jest.fn() }));
jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const job = require('../src/jobs/priceRefresh');

describe('priceRefresh circuit skip (#814)', () => {
  beforeEach(() => {
    mockRefreshAll.mockClear();
    job.start();
  });
  afterEach(() => job.stop());

  it('skips the refresh when all source circuits are open', async () => {
    mockCircuitStates.mockReturnValue([{ name: 'a', open: true }, { name: 'b', open: true }]);
    await mockTick();
    expect(mockRefreshAll).not.toHaveBeenCalled();
  });

  it('refreshes when at least one source circuit is closed', async () => {
    mockCircuitStates.mockReturnValue([{ name: 'a', open: true }, { name: 'b', open: false }]);
    await mockTick();
    expect(mockRefreshAll).toHaveBeenCalledTimes(1);
  });
});
