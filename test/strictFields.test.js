'use strict';

const { strictFields } = require('../src/middleware/requestValidation');

// #845
describe('strictFields (STRICT_REQUESTS)', () => {
  const mw = strictFields(['name']);
  afterEach(() => { delete process.env.STRICT_REQUESTS; });

  test('is a no-op when the flag is unset', () => {
    const next = jest.fn();
    const req = { body: { name: 'a', extra: 1 } };
    mw(req, {}, next);
    expect(next).toHaveBeenCalledWith();
    expect(req.body.extra).toBe(1);
  });

  test('rejects unknown fields when STRICT_REQUESTS=true', () => {
    process.env.STRICT_REQUESTS = 'true';
    const next = jest.fn();
    mw({ body: { name: 'a', extra: 1 } }, {}, next);
    const err = next.mock.calls[0][0];
    expect(err.details.unknown_fields).toEqual(['extra']);
  });

  test('strips unknown fields when STRICT_REQUESTS=strip', () => {
    process.env.STRICT_REQUESTS = 'strip';
    const next = jest.fn();
    const req = { body: { name: 'a', extra: 1 } };
    mw(req, {}, next);
    expect(next).toHaveBeenCalledWith();
    expect(req.body).toEqual({ name: 'a' });
  });
});
