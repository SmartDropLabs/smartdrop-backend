"use strict";

const knexFactory = require("knex");
const config = require("../config");

let db = null;

async function checkPoolHealth() {
  if (!db || !db.client || !db.client.pool) {
    return { total: 0, idle: 0, waiting: 0 };
  }
  const pool = db.client.pool;
  return {
    total: typeof pool.numUsed === 'function' ? pool.numUsed() + pool.numFree() : (pool.totalCount || 0),
    idle: typeof pool.numFree === 'function' ? pool.numFree() : (pool.idleCount || 0),
    waiting: typeof pool.numPendingAcquires === 'function' ? pool.numPendingAcquires() : (pool.waitingCount || 0),
  };
}

/**
 * Replica lag in seconds (#853). Returns null when the server is not a replica
 * or the lag cannot be read, so the health payload never reports a false 0.
 */
async function checkReplicaLagSeconds() {
  try {
    const result = await db.raw(
      "SELECT EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp())) AS lag",
    );
    const rows = (result && result.rows) || result;
    const lag = Array.isArray(rows) && rows[0] ? rows[0].lag : null;
    const num = lag === null || lag === undefined ? NaN : Number(lag);
    return Number.isFinite(num) ? Math.max(0, num) : null;
  } catch (_err) {
    return null;
  }
}

async function checkDatabase() {
  if (!config.databaseUrl) {
    return { configured: false, checked: false, status: "unavailable" };
  }

  try {
    if (!db) {
      db = knexFactory({
        client: "pg",
        connection: {
          connectionString: config.databaseUrl,
          connectionTimeoutMillis: 1000,
          query_timeout: 1000,
        },
        acquireConnectionTimeout: 1000,
        pool: { min: 0, max: 1 },
      });
    }

    await db.raw("SELECT 1");
    const pool = await checkPoolHealth();
    const replicaLagSeconds = await checkReplicaLagSeconds();
    return { configured: true, checked: true, status: "ok", pool, replicaLagSeconds };
  } catch (_err) {
    return { configured: true, checked: true, status: "error" };
  }
}

module.exports = { checkDatabase, checkPoolHealth, checkReplicaLagSeconds };
