'use strict';

jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
const { backoffMs } = require('../src/services/webhookDispatcher');

// #806
describe('webhook backoff cap', () => {
  it('never exceeds the configured max delay however many attempts', () => {
    const delay = backoffMs(40, { retryBaseMs: 1000, retryFactor: 2, retryMaxMs: 60000, random: () => 1 });
    expect(delay).toBeLessThanOrEqual(60000);
  });

  it('still grows exponentially below the cap', () => {
    const a = backoffMs(1, { retryBaseMs: 1000, retryFactor: 2, retryMaxMs: 60000, random: () => 1 });
    const b = backoffMs(3, { retryBaseMs: 1000, retryFactor: 2, retryMaxMs: 60000, random: () => 1 });
    expect(b).toBeGreaterThan(a);
  });
});
