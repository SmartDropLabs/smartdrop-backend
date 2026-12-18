'use strict';

jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
const { createCircuitBreaker } = require('../src/services/sources/circuitBreaker');

// #802
describe('source circuit breaker half-open', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const make = () => createCircuitBreaker({ sourceName: 'x', cooldownMs: 1000, reminderIntervalMs: 1000 });

  it('lets exactly one trial call through after the cooldown', () => {
    const cb = make();
    cb.open();
    expect(cb.isOpen()).toBe(true);
    jest.advanceTimersByTime(1500);
    expect(cb.isOpen()).toBe(false); // the trial
    expect(cb.isOpen()).toBe(true); // everyone else is still blocked
  });

  it('closes after a successful trial', () => {
    const cb = make();
    cb.open();
    jest.advanceTimersByTime(1500);
    cb.isOpen();
    cb.close();
    expect(cb.isOpen()).toBe(false);
    expect(cb.isOpen()).toBe(false);
  });

  it('reopens when the trial fails', () => {
    const cb = make();
    cb.open();
    jest.advanceTimersByTime(1500);
    cb.isOpen();
    cb.open();
    expect(cb.isOpen()).toBe(true);
  });
});
