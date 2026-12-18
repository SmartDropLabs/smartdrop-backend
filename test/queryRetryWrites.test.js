'use strict';

jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
const { queryWithRetry } = require('../src/database/queryRetry');

// #796
describe('queryWithRetry writes', () => {
  it('does not retry a write on a generic timeout', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('connection timeout'));
    await expect(queryWithRetry(fn, { isWrite: true, baseDelayMs: 1 })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries a write after a serialization failure', async () => {
    const err = Object.assign(new Error('serialization'), { code: '40001' });
    const fn = jest.fn().mockRejectedValueOnce(err).mockResolvedValueOnce('ok');
    await expect(queryWithRetry(fn, { isWrite: true, baseDelayMs: 1 })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
