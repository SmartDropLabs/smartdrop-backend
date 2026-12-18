'use strict';

jest.mock('../src/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
const { withTransaction } = require('../src/database/transaction');

// #798 — nested calls must open a savepoint, not a second top-level transaction.
describe('nested transactions', () => {
  it('uses a savepoint on the parent trx instead of db.transaction', async () => {
    const savepoint = { isCompleted: () => false, commit: jest.fn(), rollback: jest.fn() };
    const parentTrx = { transaction: jest.fn().mockResolvedValue(savepoint) };
    const db = { transaction: jest.fn() };
    await withTransaction(db, async (trx) => trx, { trx: parentTrx });
    expect(parentTrx.transaction).toHaveBeenCalledTimes(1);
    expect(db.transaction).not.toHaveBeenCalled();
  });
});
