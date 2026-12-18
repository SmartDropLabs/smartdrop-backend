'use strict';

const { fetchWithTimeout } = require('../src/services/sources/fetchWithTimeout');

// #801 — the underlying request must be aborted, not just abandoned.
describe('fetchWithTimeout', () => {
  afterEach(() => { delete global.fetch; });

  it('aborts the request signal on timeout', async () => {
    let seenSignal;
    global.fetch = jest.fn((url, opts) => {
      seenSignal = opts.signal;
      return new Promise((_, reject) => {
        opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    });

    await expect(fetchWithTimeout('https://example.com', {}, 20)).rejects.toMatchObject({ code: 'ABORT_ERROR' });
    expect(seenSignal.aborted).toBe(true);
  });
});
