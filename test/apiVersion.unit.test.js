'use strict';

const {
  negotiateVersion,
  DEFAULT_API_VERSION,
  SUPPORTED_VERSIONS,
} = require('../src/middleware/apiVersion');

describe('Issue #842: explicit default API version', () => {
  test('DEFAULT_API_VERSION is an explicit, documented constant', () => {
    expect(DEFAULT_API_VERSION).toBe('1');
    expect(SUPPORTED_VERSIONS).toContain(DEFAULT_API_VERSION);
  });

  test('requests with no version signal resolve to DEFAULT_API_VERSION', () => {
    const req = { headers: {}, query: {}, path: '/prices' };
    const res = { setHeader: jest.fn() };
    const next = jest.fn();

    negotiateVersion(req, res, next);

    expect(req.apiVersion).toBe(DEFAULT_API_VERSION);
    expect(res.setHeader).toHaveBeenCalledWith('X-API-Version', `v${DEFAULT_API_VERSION}`);
    expect(next).toHaveBeenCalled();
  });
});
