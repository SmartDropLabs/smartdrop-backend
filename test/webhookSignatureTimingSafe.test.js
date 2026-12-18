'use strict';

const crypto = require('crypto');
const { sign, verify } = require('../src/services/webhookSignature');

// #804 — signatures are compared in constant time.
describe('webhook signature comparison', () => {
  it('uses crypto.timingSafeEqual for equal-length signatures', () => {
    const spy = jest.spyOn(crypto, 'timingSafeEqual');
    const sig = sign('secret', '{"a":1}');
    verify('secret', '{"a":1}', sig);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('rejects a tampered signature', () => {
    const sig = sign('secret', '{"a":1}');
    expect(verify('secret', '{"a":2}', sig)).toBeFalsy();
  });
});
