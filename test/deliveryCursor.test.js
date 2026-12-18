'use strict';

const mockRedis = { zrevrangebyscore: jest.fn() };
jest.mock('../src/services/cache', () => ({
  getClient: () => mockRedis,
  mget: jest.fn(async (keys) => keys.map((k) => ({ id: k.replace('webhook_delivery:', '') }))),
}));
jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../src/services/dataRetention', () => ({}));
jest.mock('../src/repositories/webhookRepository', () => ({}));

const repo = require('../src/repositories/deliveryRepository');
const { decodeCursor } = require('../src/utils/stablePagination');

// #847
describe('deliveryRepository.listByWebhookCursor', () => {
  test('returns a page and a cursor encoding the last seen score and id', async () => {
    mockRedis.zrevrangebyscore.mockResolvedValue(['d3', '300', 'd2', '200', 'd1', '100']);
    const page = await repo.listByWebhookCursor('w1', { limit: 2 });
    expect(page.items.map((r) => r.id)).toEqual(['d3', 'd2']);
    expect(page.hasMore).toBe(true);
    expect(decodeCursor(page.nextCursor)).toEqual({ sortValue: 200, rowId: 'd2' });
  });

  test('skips already served rows that share the cursor score', async () => {
    const first = await (async () => {
      mockRedis.zrevrangebyscore.mockResolvedValue(['b', '200', 'a', '200']);
      return repo.listByWebhookCursor('w1', { limit: 1 });
    })();
    mockRedis.zrevrangebyscore.mockResolvedValue(['b', '200', 'a', '200']);
    const second = await repo.listByWebhookCursor('w1', { limit: 1, cursor: first.nextCursor });
    expect(first.items[0].id).toBe('b');
    expect(second.items[0].id).toBe('a');
    expect(second.hasMore).toBe(false);
  });
});
