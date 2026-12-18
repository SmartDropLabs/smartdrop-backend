'use strict';

const redis = {
  scan: jest.fn(async () => ['0', ['session:a', 'session:b']]),
  ttl: jest.fn(async () => -2 + 2), // 0 => expired
  memory: jest.fn(async () => 100),
  multi: jest.fn(),
};
jest.mock('../src/services/cache', () => ({ getClient: () => redis }));
jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { runRetention } = require('../src/services/dataRetention');

// #809
describe('data retention dry run', () => {
  beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  it('reports counts and samples without deleting anything', async () => {
    const result = await runRetention({ dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(result.count).toBe(2);
    expect(result.samples).toEqual(expect.arrayContaining(['session:a']));
    expect(redis.multi).not.toHaveBeenCalled();
  });
});
