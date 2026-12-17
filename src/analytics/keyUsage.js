"use strict";

/**
 * API key usage analytics (#669).
 *
 * Summarises the per-key request records that `auditApiKeyUsage` already
 * writes to `api_key_audit_logs` (endpoint, IP, status code, response time,
 * timestamp). No new table or write path is added here.
 */

const apiKeyAuditLog = require("../services/apiKeyAuditLog");
const logger = require('../logger');

const DEFAULT_SAMPLE_SIZE = 1000;
const MAX_SAMPLE_SIZE = 5000;

/**
 * Pure aggregation over audit log rows. Rows may be in any order.
 *
 * @param {Array<{endpoint?: string, ip_address?: string, status_code?: number|null,
 *   response_time_ms?: number|null, created_at?: string|Date}>} rows
 */
function summarizeKeyUsage(rows) {
  const byEndpoint = {};
  const byStatus = {};
  const ips = new Set();
  let errorCount = 0;
  let totalMs = 0;
  let timedCount = 0;
  let lastSeen = null;

  for (const row of rows) {
    if (row.endpoint) {
      byEndpoint[row.endpoint] = (byEndpoint[row.endpoint] || 0) + 1;
    }
    if (row.status_code != null) {
      byStatus[row.status_code] = (byStatus[row.status_code] || 0) + 1;
      if (row.status_code >= 400) errorCount += 1;
    }
    if (row.ip_address) ips.add(row.ip_address);
    if (typeof row.response_time_ms === "number") {
      totalMs += row.response_time_ms;
      timedCount += 1;
    }
    const ts = row.created_at ? new Date(row.created_at) : null;
    if (ts && !Number.isNaN(ts.getTime()) && (!lastSeen || ts > lastSeen)) {
      lastSeen = ts;
    }
  }

  const totalRequests = rows.length;
  return {
    totalRequests,
    errorCount,
    errorRate: totalRequests
      ? Math.round((errorCount / totalRequests) * 10000) / 10000
      : 0,
    avgResponseMs: timedCount
      ? Math.round((totalMs / timedCount) * 100) / 100
      : 0,
    distinctIps: ips.size,
    byEndpoint,
    byStatus,
    lastSeen: lastSeen ? lastSeen.toISOString() : null,
  };
}

/**
 * Track last_used_at updates without hot-looping the key store (#875).
 *
 * `touch()`-style writes fire per request, which means one Redis read plus
 * one Redis write for every authenticated call. Requests are buffered here
 * instead: markKeyUsed() only records the newest timestamp in memory, and a
 * single flush timer persists at most one update per key per interval.
 */
const lastUsedBuffer = new Map(); // keyId → ISO timestamp of latest use
const DEFAULT_FLUSH_INTERVAL_MS = 30_000;
let flushTimer = null;

/** Record that a key was used, without touching the store yet. */
function markKeyUsed(keyId, usedAt = new Date().toISOString()) {
  if (!keyId) return;
  lastUsedBuffer.set(keyId, usedAt);
}

/** Persist every buffered timestamp at most once per key, then clear. */
async function flushLastUsed() {
  if (lastUsedBuffer.size === 0) return 0;
  const pending = [...lastUsedBuffer.entries()];
  lastUsedBuffer.clear();
  // Required lazily so analytics never pulls the API-key service (and its
  // redis client) into the module graph at load time.
  const apiKeys = require("../services/apiKeys");
  let written = 0;
  for (const [keyId, usedAt] of pending) {
    try {
      const record = await apiKeys.getKey(keyId);
      if (record && record.revoked_at === undefined) {
        record.last_used_at = usedAt;
        await apiKeys.touch(record);
        written += 1;
      }
    } catch (err) {
      logger.warn("Failed to flush key last_used_at", {
        key_id: keyId,
        error: err.message,
      });
    }
  }
  return written;
}

/** Start the periodic flusher. Safe to call repeatedly. */
function startLastUsedTracking({
  intervalMs = DEFAULT_FLUSH_INTERVAL_MS,
} = {}) {
  if (flushTimer) return;
  flushTimer = setInterval(() => {
    flushLastUsed().catch(() => {});
  }, intervalMs);
  if (flushTimer.unref) flushTimer.unref();
}

/** Stop the periodic flusher and persist whatever is still buffered. */
function stopLastUsedTracking() {
  if (!flushTimer) return;
  clearInterval(flushTimer);
  flushTimer = null;
  const pending = flushLastUsed();
  return pending;
}

/**
 * Usage summary for one key, based on its most recent audit rows.
 * `sampleSize` reports how many rows were aggregated, so callers can tell
 * when the summary covers only the latest slice of history.
 *
 * @param {string} keyId
 * @param {{limit?: number}} [options]
 */
async function getKeyUsageSummary(keyId, { limit = DEFAULT_SAMPLE_SIZE } = {}) {
  const parsed = Math.floor(Number(limit));
  const sampleLimit = Math.min(
    Math.max(parsed > 0 ? parsed : DEFAULT_SAMPLE_SIZE, 1),
    MAX_SAMPLE_SIZE,
  );
  const rows = await apiKeyAuditLog.getKeyAuditLog(keyId, sampleLimit, 0);
  return { sampleSize: rows.length, ...summarizeKeyUsage(rows) };
}

module.exports = {
  summarizeKeyUsage,
  getKeyUsageSummary,
  markKeyUsed,
  flushLastUsed,
  startLastUsedTracking,
  stopLastUsedTracking,
};
