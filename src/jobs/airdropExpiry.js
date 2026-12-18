'use strict';

const cron = require('node-cron');
const airdropsService = require('../services/airdrops');
const webhookDispatcher = require('../services/webhookDispatcher');
const config = require('../config');
const logger = require('../logger');

let scheduledTask = null;

const HORIZON_MAX_RETRIES = 3;
const HORIZON_RETRY_BASE_MS = 1000;

async function fetchCurrentLedgerWithRetry(maxRetries = HORIZON_MAX_RETRIES, baseDelayMs = HORIZON_RETRY_BASE_MS) {
  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await airdropsService.getCurrentLedger();
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        const delay = baseDelayMs * 2 ** (attempt - 1);
        logger.warn('Horizon call failed, retrying ledger sequence fetch', {
          attempt,
          maxRetries,
          delayMs: delay,
          error: err.message,
        });
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  throw lastError;
}

/**
 * One reconciliation pass: scans every non-terminal airdrop and expires any
 * whose expiry_ledger has passed the current Horizon ledger. Exported
 * separately from start() so tests can drive a single tick deterministically
 * instead of waiting on cron.
 */
async function tick() {
  let currentLedger;
  try {
    currentLedger = await fetchCurrentLedgerWithRetry();
  } catch (err) {
    // Matches priceOracle.js's graceful-degradation style: Horizon being
    // temporarily unreachable is expected and recoverable — log and skip
    // this cycle rather than crashing the job or throwing out of the cron
    // callback.
    logger.warn('Airdrop expiry check skipped, Horizon unreachable', { error: err.message });
    return;
  }

  let expiredCount = 0;
  let scannedCount = 0;

  for await (const batch of airdropsService.scanIds()) {
    for (const id of batch) {
      scannedCount += 1;

      let airdrop;
      try {
        airdrop = await airdropsService.get(id);
      } catch (err) {
        logger.error('Airdrop expiry check failed to read airdrop, skipping', {
          airdrop_id: id,
          error: err.message,
        });
        continue;
      }

      if (!airdrop || airdropsService.TERMINAL_STATUSES.has(airdrop.status)) continue;
      // #815 — normalize both sides to numbers: event-sourced values arrive as
      // strings, and mixed string/number comparison is not reliable.
      const expiryLedger = Number(airdrop.expiry_ledger);
      if (!expiryLedger || expiryLedger > Number(currentLedger)) continue;

      // Cheap pre-filter above avoids an unnecessary Lua round trip for the
      // (typically vast majority of) airdrops nowhere near expiry.
      // markExpired re-checks status and expiry_ledger atomically — if this
      // pre-filter read was stale, or another cycle/process already
      // transitioned it, markExpired safely no-ops instead of double-firing.
      let updated;
      try {
        updated = await airdropsService.markExpired(id, currentLedger);
      } catch (err) {
        logger.error('Airdrop expiry transition failed, skipping', {
          airdrop_id: id,
          error: err.message,
        });
        continue;
      }
      if (!updated) continue;

      expiredCount += 1;
      try {
        await webhookDispatcher.dispatch({
          event_type: 'airdrop.failed',
          event_id: `evt_airdrop_expired_${id}_${currentLedger}`,
          data: {
            airdrop_id: id,
            reason: 'expired',
            expiry_ledger: updated.expiry_ledger,
            current_ledger: currentLedger,
          },
        });
      } catch (err) {
        // The transition already committed — the airdrop is correctly
        // expired regardless of whether the webhook delivery attempt
        // itself failed to enqueue. Losing this specific delivery on a
        // dispatch-time error (as opposed to an individual subscriber's
        // endpoint failing, which webhookDispatcher already retries) is an
        // accepted gap here — see #84 for the broader non-atomic-writes
        // theme this falls under.
        logger.error('Airdrop expiry webhook dispatch failed', {
          airdrop_id: id,
          error: err.message,
        });
      }
    }
  }

  logger.info('Airdrop expiry check completed', {
    currentLedger,
    scanned: scannedCount,
    expired: expiredCount,
  });
}

function start() {
  if (scheduledTask) return;

  const intervalSeconds = config.airdrops.expiryCheckIntervalSeconds;

  // Validate that the interval evenly divides 60 so the cron
  // expression produces a correct schedule. Non-divisor intervals (e.g.
  // 7 seconds) would create an incorrect cron schedule with node-cron's
  // second-level syntax.
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 1 || intervalSeconds > 59 || 60 % intervalSeconds !== 0) {
    throw new Error(
      `airdrops.expiryCheckIntervalSeconds must be a whole number between 1 and 59 that evenly divides 60 ` +
      `(got ${intervalSeconds}). Non-divisor intervals produce incorrect cron schedules. ` +
      `Valid values: 1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60.`
    );
  }

  const cronExpression = `*/${intervalSeconds} * * * * *`;

  scheduledTask = cron.schedule(
    cronExpression,
    () => {
      tick().catch((err) => {
        logger.error('Airdrop expiry check failed', { error: err.message });
      });
    },
    { scheduled: true },
  );

  logger.info('Airdrop expiry job started', { intervalSeconds });
}

function stop() {
  if (scheduledTask) {
    scheduledTask.stop();
    scheduledTask = null;
    logger.info('Airdrop expiry job stopped');
  }
}

module.exports = { start, stop, tick };
