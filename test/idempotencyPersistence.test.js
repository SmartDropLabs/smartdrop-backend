'use strict';

const store = new Map();
jest.mock('../src/services/cache', () => ({
  get: jest.fn(async (k) => store.get(k) ?? null),
  set: jest.fn(async (k, v) => { store.set(k, v); }),
}));
jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

// #807 — records live in the shared cache store (Redis), not process memory.
describe('idempotency persistence', () => {
  it('survives a module reload (simulated restart) because it is stored externally', async () => {
    let mod = require('../src/services/idempotency');
    await mod.storeIdempotencyResponse('k1', 201, { id: 1 });
    jest.resetModules();
    mod = require('../src/services/idempotency');
    await expect(mod.getIdempotencyResponse('k1')).resolves.toMatchObject({ statusCode: 201 });
  });
});
