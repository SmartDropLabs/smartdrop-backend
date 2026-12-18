'use strict';

jest.mock('../src/services/cache', () => ({ getClient: jest.fn(), get: jest.fn(), set: jest.fn(), del: jest.fn() }));
jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
const { isExpired } = require('../src/services/adminSession');

// #808 — idle activity alone must not keep a session alive past its absolute lifetime.
describe('admin session absolute timeout', () => {
  const now = Date.parse('2026-06-01T12:00:00Z');

  it('expires a recently-active session once the absolute window has passed', () => {
    const record = {
      created_at: '2026-06-01T00:00:00Z',
      last_activity_at: '2026-06-01T11:59:00Z',
      absolute_expires_at: '2026-06-01T10:00:00Z',
      idle_expires_at: '2026-06-01T13:00:00Z',
    };
    expect(isExpired(record, now)).toBe(true);
  });

  it('keeps a session that is inside both windows', () => {
    const record = {
      created_at: '2026-06-01T11:00:00Z',
      last_activity_at: '2026-06-01T11:59:00Z',
      absolute_expires_at: '2026-06-01T20:00:00Z',
      idle_expires_at: '2026-06-01T13:00:00Z',
    };
    expect(isExpired(record, now)).toBe(false);
  });
});
