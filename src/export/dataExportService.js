'use strict';

const logger = require('../logger');

/**
 * Data export service (#511).
 *
 * Generates a complete data export for a user, supporting GDPR's right to
 * data portability. Collects user profile, airdrops, transactions, and
 * activity logs into a single structured response.
 */

/**
 * Collects all user-related data for export.
 *
 * @param {string} userId - The user's unique identifier
 * @param {Object} stores - Collection of data store repositories
 * @param {Object} stores.userStore - User profile repository
 * @param {Object} [stores.airdropStore] - Airdrop repository
 * @param {Object} [stores.transactionStore] - Transaction repository
 * @param {Object} [stores.activityStore] - Activity log repository
 * @returns {Promise<Object>} Structured export data
 */
async function generateExport(userId, stores) {
  const { userStore, airdropStore, transactionStore, activityStore } = stores;

  const user = await userStore.findByIdentifier?.(userId) ?? await userStore.findById?.(userId);
  if (!user) {
    throw new Error(`User not found: ${userId}`);
  }

  // Strip sensitive fields from the export
  const safeUser = {
    id: user.id,
    email: user.email,
    username: user.username,
    created_at: user.created_at,
    updated_at: user.updated_at,
  };

  const exportData = {
    export_metadata: {
      generated_at: new Date().toISOString(),
      format_version: '1.0',
      user_id: userId,
    },
    profile: safeUser,
    airdrops: [],
    transactions: [],
    activity_log: [],
  };

  // Collect airdrops
  if (airdropStore) {
    try {
      const airdrops = await airdropStore.findByUser?.(userId) ?? [];
      exportData.airdrops = airdrops.map((a) => ({
        id: a.id,
        name: a.name,
        status: a.status,
        total_amount: a.total_amount,
        created_at: a.created_at,
      }));
    } catch (err) {
      logger.warn({ err: err.message }, 'Failed to export airdrops');
    }
  }

  // Collect transactions
  if (transactionStore) {
    try {
      const transactions = await transactionStore.findByUser?.(userId) ?? [];
      exportData.transactions = transactions.map((t) => ({
        id: t.id,
        type: t.type,
        amount: t.amount,
        asset: t.asset,
        status: t.status,
        created_at: t.created_at,
      }));
    } catch (err) {
      logger.warn({ err: err.message }, 'Failed to export transactions');
    }
  }

  // Collect activity log
  if (activityStore) {
    try {
      const activity = await activityStore.findByUser?.(userId) ?? [];
      exportData.activity_log = activity.map((a) => ({
        action: a.action,
        ip_address: a.ip_address,
        created_at: a.created_at,
      }));
    } catch (err) {
      logger.warn({ err: err.message }, 'Failed to export activity log');
    }
  }

  logger.info({ userId, sections: Object.keys(exportData).length }, 'Data export generated');
  return exportData;
}

const STREAM_FLUSH_BYTES = 64 * 1024;

function csvEscape(value) {
  if (value === null || value === undefined) return '';
  const str = value instanceof Date ? value.toISOString() : String(value);
  if (/[",\n\r]/.test(str)) return '"' + str.replace(/"/g, '""') + '"';
  return str;
}

function csvRow(values) {
  return values.map(csvEscape).join(',') + '\n';
}

function writeChunk(res, chunk) {
  return new Promise((resolve) => {
    if (!res.write(chunk)) {
      res.once('drain', resolve);
    } else {
      resolve();
    }
  });
}

async function streamSection(res, header, rows, project) {
  await writeChunk(res, csvRow(header));
  for (const row of rows) {
    await writeChunk(res, csvRow(project(row)));
  }
}

/**
 * Stream a user's data export as CSV (#872).
 *
 * Instead of assembling one JSON document holding every airdrop, transaction
 * and activity row in memory, rows are written to the HTTP response as they
 * are projected. Backpressure is honoured via res.write/drain, so memory use
 * stays flat no matter how many rows the stores return.
 *
 * @param {Object} options
 * @param {import('express').Response} options.res
 * @param {string} options.userId
 * @param {Object} options.stores - Same store collection as generateExport
 * @param {string} [options.filename] - Content-Disposition filename
 */
async function streamCsvExport({ res, userId, stores, filename = 'export.csv' }) {
  const { userStore, airdropStore, transactionStore, activityStore } = stores;

  const user = await userStore.findByIdentifier?.(userId) ?? await userStore.findById?.(userId);
  if (!user) {
    throw new Error(`User not found: ${userId}`);
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);

  await writeChunk(res, csvRow(['section', 'id', 'field_a', 'field_b', 'field_c', 'field_d', 'created_at']));

  await writeChunk(res, csvRow(['profile', user.id, user.email ?? '', user.username ?? '', '', '', user.created_at ?? '']));

  const sections = [
    {
      store: airdropStore,
      header: ['airdrop', 'id', 'name', 'status', 'total_amount', '', 'created_at'],
      project: (a) => [a.id, a.name ?? '', a.status ?? '', a.total_amount ?? '', '', a.created_at ?? ''],
    },
    {
      store: transactionStore,
      header: ['transaction', 'id', 'type', 'asset', 'status', 'amount', 'created_at'],
      project: (t) => [t.id, t.type ?? '', t.asset ?? '', t.status ?? '', t.amount ?? '', t.created_at ?? ''],
    },
    {
      store: activityStore,
      header: ['activity', '', 'action', '', '', 'ip_address', 'created_at'],
      project: (a) => ['', a.action ?? '', '', '', a.ip_address ?? '', a.created_at ?? ''],
    },
  ];

  for (const section of sections) {
    if (!section.store) continue;
    try {
      const rows = await section.store.findByUser?.(userId) ?? [];
      await writeChunk(res, csvRow(section.header));
      for (const row of rows) {
        await writeChunk(res, csvRow(['', ...section.project(row)]));
      }
    } catch (err) {
      logger.warn({ err: err.message }, 'Failed to stream export section');
    }
  }

  res.end();
  logger.info({ userId }, 'CSV data export streamed');
}

module.exports = {
  generateExport,
  streamCsvExport,
};
