'use strict';

jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { scrubPii } = require('../src/services/errorTracker');

// #854
describe('errorTracker scrubPii', () => {
  const addr = `G${'A'.repeat(55)}`;

  test('scrubs emails and Stellar addresses in nested values', () => {
    const input = { msg: `failed for bob@example.com at ${addr}`, nested: [{ to: 'a.b@c.io' }] };
    const out = scrubPii(input);
    expect(out.msg).toBe('failed for [email] at [address]');
    expect(out.nested[0].to).toBe('[email]');
    expect(input.msg).toContain('bob@example.com');
  });

  test('leaves non-string values and clean strings alone', () => {
    expect(scrubPii({ n: 5, ok: true, s: 'plain' })).toEqual({ n: 5, ok: true, s: 'plain' });
    expect(scrubPii(null)).toBeNull();
  });
});
