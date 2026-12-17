'use strict';

/**
 * #811 — transient SMTP 4xx failures must be retried with jittered backoff
 * instead of failing the email send outright.
 */

jest.mock('../src/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const { isTransientError, calculateBackoffDelay } = require('../src/jobs/retryWrapper');

describe('retryWrapper SMTP response codes (#811)', () => {
  it('treats an SMTP 4xx reply code as transient', () => {
    const err = new Error('450 Mailbox temporarily unavailable');
    err.responseCode = 450;
    expect(isTransientError(err)).toBe(true);
  });

  it('treats an SMTP 5xx reply code as permanent', () => {
    const err = new Error('550 No such user');
    err.responseCode = 550;
    expect(isTransientError(err)).toBe(false);
  });

  it('adds jitter so repeated backoff delays are not identical', () => {
    const delays = new Set(
      Array.from({ length: 20 }, () => calculateBackoffDelay(1, { initialDelayMs: 2000 })),
    );
    expect(delays.size).toBeGreaterThan(1);
  });
});

describe('registerEmailHandler retries transient SMTP failures (#811)', () => {
  beforeEach(() => {
    jest.resetModules();
  });

  it('retries once on a transient SMTP 4xx then succeeds', async () => {
    jest.doMock('../src/services/jobQueue', () => ({
      register: jest.fn(),
    }));
    const jobQueue = require('../src/services/jobQueue');
    const { registerEmailHandler } = require('../src/services/emailQueue');

    const transientErr = new Error('421 Try again later');
    transientErr.responseCode = 421;

    const send = jest
      .fn()
      .mockRejectedValueOnce(transientErr)
      .mockResolvedValueOnce({ messageId: 'abc' });

    registerEmailHandler({ send });
    const handler = jobQueue.register.mock.calls[0][1];

    await handler({ data: { to: 'a@b.com', subject: 'hi' } });

    expect(send).toHaveBeenCalledTimes(2);
  });
});
