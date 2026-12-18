'use strict';

const mockConfig = { databaseUrl: 'postgres://localhost/smartdrop' };
const mockKnexFactory = jest.fn();
jest.mock('../src/config', () => mockConfig);
jest.mock('knex', () => mockKnexFactory);

// #853
describe('database health replica lag', () => {
  beforeEach(() => {
    jest.resetModules();
    mockKnexFactory.mockReset();
  });

  test('includes replicaLagSeconds in the health payload', async () => {
    const raw = jest.fn()
      .mockResolvedValueOnce([{ '?column?': 1 }])
      .mockResolvedValueOnce({ rows: [{ lag: '2.5' }] });
    mockKnexFactory.mockReturnValue({ raw });
    const { checkDatabase } = require('../src/services/dbHealth');

    const health = await checkDatabase();
    expect(health.status).toBe('ok');
    expect(health.replicaLagSeconds).toBe(2.5);
  });

  test('reports null (not 0) when lag is unavailable', async () => {
    const raw = jest.fn()
      .mockResolvedValueOnce([{ '?column?': 1 }])
      .mockResolvedValueOnce({ rows: [{ lag: null }] });
    mockKnexFactory.mockReturnValue({ raw });
    const { checkDatabase } = require('../src/services/dbHealth');

    expect((await checkDatabase()).replicaLagSeconds).toBeNull();
  });
});
