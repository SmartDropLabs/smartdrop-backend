'use strict';

const crypto = require('crypto');
const { verifyJwt, base64UrlEncode } = require('../src/middleware/jwtAuth');

const SECRET = 'test-secret';

function buildToken(header, payload, { sign = true } = {}) {
  const headerB64 = base64UrlEncode(Buffer.from(JSON.stringify(header)));
  const payloadB64 = base64UrlEncode(Buffer.from(JSON.stringify(payload)));
  const data = `${headerB64}.${payloadB64}`;

  if (!sign) {
    return `${data}.`;
  }

  const sig = crypto.createHmac('sha256', SECRET).update(data).digest();
  return `${data}.${base64UrlEncode(sig)}`;
}

describe('Issue #830: jwtAuth rejects alg=none', () => {
  const futureExp = Math.floor(Date.now() / 1000) + 3600;

  it('accepts a properly signed HS256 token', () => {
    const token = buildToken(
      { alg: 'HS256', typ: 'JWT' },
      { sub: 'user1', exp: futureExp },
    );
    expect(() => verifyJwt(token, SECRET)).not.toThrow();
  });

  it('rejects a token with alg=none and no signature', () => {
    const token = buildToken(
      { alg: 'none', typ: 'JWT' },
      { sub: 'user1', exp: futureExp },
      { sign: false },
    );
    expect(() => verifyJwt(token, SECRET)).toThrow(/algorithm/i);
  });

  it('rejects a token signed with a disallowed algorithm', () => {
    const token = buildToken(
      { alg: 'ES256', typ: 'JWT' },
      { sub: 'user1', exp: futureExp },
      { sign: false },
    );
    expect(() => verifyJwt(token, SECRET)).toThrow(/algorithm/i);
  });
});
