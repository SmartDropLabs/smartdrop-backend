'use strict';

jest.mock('../services/cache', () => ({
  del: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const featureFlags = require('../services/featureFlags');
const { DEFAULT_FLAGS, setFlag, getAllFlags, removeFlag } = featureFlags;

// #810 — defaults must live in one exported DEFAULT_FLAGS object instead of
// being scattered `?? literal` fallbacks, so callers can introspect what an
// unset flag resolves to.
describe('featureFlags DEFAULT_FLAGS (#810)', () => {
  afterEach(() => {
    removeFlag('defaults-test');
  });

  it('exports the default flag shape', () => {
    expect(DEFAULT_FLAGS).toEqual({
      enabled: true,
      percentage: 100,
      allowlist: [],
      denylist: [],
    });
  });

  it('applies DEFAULT_FLAGS values for any field left unset', () => {
    setFlag('defaults-test', {});
    const flag = getAllFlags()['defaults-test'];
    expect(flag.enabled).toBe(DEFAULT_FLAGS.enabled);
    expect(flag.percentage).toBe(DEFAULT_FLAGS.percentage);
    expect(flag.allowlist).toEqual(DEFAULT_FLAGS.allowlist);
    expect(flag.denylist).toEqual(DEFAULT_FLAGS.denylist);
  });
});
