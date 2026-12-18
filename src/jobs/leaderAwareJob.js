'use strict';

/**
 * Leader-aware job wrapper.
 *
 * Wraps a job module (e.g. priceRefresh, webhookRetryWorker, airdropExpiry)
 * with leader-election coordination so that the underlying job's scheduled
 * work only actually executes on the instance that currently holds the
 * Redis-based leader lease.
 *
 * Non-leader instances remain ready to take over if the current leader's
 * lease expires. Leadership state transitions are logged clearly for
 * debugging in production.
 *
 * Usage:
 *   const leaderElection = require('../services/leaderElection');
 *   const priceRefreshJob = require('./priceRefresh');
 *   const wrappedJob = makeLeaderAwareJob({
 *     job: priceRefreshJob,
 *     jobName: 'price_refresh',
 *     leaderElection: leaderElection.createLeaderElection('price_refresh'),
 *     logger: require('../logger'),
 *   });
 *   wrappedJob.start();  // only starts underlying job if leader
 *   wrappedJob.stop();   // stops underlying job and releases lease
 *   wrappedJob.getHealth(); // includes leadership info
 */

function makeLeaderAwareJob({ job, jobName, leaderElection, logger }) {
  let underlyingStarted = false;
  let manualStop = false;
  let leadershipLostWhileRunning = false;

  // Capture the true originals once at construction so start()/stop() cycles
  // never layer wrappers on top of previous wrappers (#119).
  const trueTryAcquire = leaderElection.tryAcquire.bind(leaderElection);
  const trueRenew = leaderElection.renew.bind(leaderElection);
  const trueStartRenewLoop = leaderElection.startRenewLoop.bind(leaderElection);
  const trueStopRenewLoop = leaderElection.stopRenewLoop.bind(leaderElection);

  // Local state for start()/stop() cycle (#399, #400)
  let checkInterval = null;
  let wrappedStartRenewLoop = null;
  let wrappedStopRenewLoop = null;
  let wrappedTryAcquire = null;
  let wrappedRenew = null;

  /**
   * Handle acquiring leadership: start the underlying job.
   */
   function onLeadershipAcquired() {
    if (manualStop) return;
    if (!underlyingStarted) {
      logger.info('Acting as leader — starting scheduled job', { job: jobName });
      job.start();
      underlyingStarted = true;
    } else if (leadershipLostWhileRunning) {
      // We lost leadership briefly and regained it — the underlying job was
      // stopped when we lost it, so restart it.
      logger.info('Re-acquired leadership — restarting scheduled job', { job: jobName });
      job.start();
      leadershipLostWhileRunning = false;
    }
  }

  /**
   * Handle losing leadership: stop the underlying job immediately.
   */
  function onLeadershipLost() {
    if (underlyingStarted) {
      logger.warn('Lost leadership — stopping scheduled job', { job: jobName });
      job.stop();
      underlyingStarted = false;
      leadershipLostWhileRunning = true;
    }
  }

  /**
   * Start the leader-election renewal loop.
   *
   * The underlying job's actual execution (cron / setInterval) is only
   * started when this instance acquires the leader lease. Non-leader
   * instances run only the renewal loop, staying ready to take over.
   */
  function start() {
    manualStop = false;
    leadershipLostWhileRunning = false;

    // Track leadership state locally
    let wasLeader = false;

    const checkLeader = () => {
      const isLeaderNow = leaderElection.isLeader();
      if (isLeaderNow && !wasLeader) {
        onLeadershipAcquired();
      } else if (!isLeaderNow && wasLeader) {
        onLeadershipLost();
      }
      wasLeader = isLeaderNow;
    };

    // Create wrapped methods locally, not on the leaderElection object (#399)
    wrappedStartRenewLoop = () => {
      trueStartRenewLoop();
      logger.info('Leader-aware job started — awaiting leadership', { job: jobName, instanceId: leaderElection.instanceId });
    };

    wrappedStopRenewLoop = async () => {
      await trueStopRenewLoop();
      if (underlyingStarted) {
        job.stop();
        underlyingStarted = false;
      }
    };

    wrappedTryAcquire = async (...args) => {
      const result = await trueTryAcquire(...args);
      checkLeader();
      return result;
    };

    wrappedRenew = async (...args) => {
      const result = await trueRenew(...args);
      checkLeader();
      return result;
    };

    // Install the wrapped methods
    leaderElection.startRenewLoop = wrappedStartRenewLoop;
    leaderElection.stopRenewLoop = wrappedStopRenewLoop;
    leaderElection.tryAcquire = wrappedTryAcquire;
    leaderElection.renew = wrappedRenew;

    // Check leadership state on a short interval to react quickly
    // to transitions detected by the renewal loop
    checkInterval = setInterval(() => {
      checkLeader();
    }, Math.min(leaderElection.renewIntervalMs || 5000, 2000));

    if (typeof checkInterval.unref === 'function') {
      checkInterval.unref();
    }

    // Initial check after a short delay to let the first acquire complete
    setTimeout(() => checkLeader(), 500);

    // Call the wrapped startRenewLoop
    wrappedStartRenewLoop();
  }

  /**
   * Stop the leader-election loop and restore original methods so a
   * subsequent start() wraps from a clean baseline (#119).
   */
  async function stop() {
    manualStop = true;
    if (checkInterval) {
      clearInterval(checkInterval);
      checkInterval = null;
    }

    // Restore original methods before stopping the renewal loop
    leaderElection.tryAcquire = trueTryAcquire;
    leaderElection.renew = trueRenew;
    leaderElection.startRenewLoop = trueStartRenewLoop;
    leaderElection.stopRenewLoop = trueStopRenewLoop;

    // Release the lease and stop the renewal loop
    await trueStopRenewLoop();

    if (underlyingStarted) {
      const result = job.stop();
      if (result && typeof result.then === 'function') {
        await result;
      }
      underlyingStarted = false;
    }

    // Clear wrapper references
    wrappedStartRenewLoop = null;
    wrappedStopRenewLoop = null;
    wrappedTryAcquire = null;
    wrappedRenew = null;

    logger.info('Leader-aware job stopped', { job: jobName });
  }

  /**
   * Returns health info including leadership status.
   */
  function getHealth() {
    const baseHealth = typeof job.getHealth === 'function' ? job.getHealth() : {};
    const leaderState = leaderElection.getState();

    return {
      ...baseHealth,
      leader: leaderState.isLeader,
      leaderInstanceId: leaderState.instanceId,
      leaderSince: leaderState.acquiredAt,
      lockKey: leaderState.lockKey,
    };
  }

  /**
   * Get the underlying leader election instance (useful for tests).
   */
  function getLeaderElection() {
    return leaderElection;
  }

  /**
   * #813 — run `fn` only if this instance currently holds the leader lease,
   * checked at call time. Closes the window between losing leadership and the
   * next periodic check, so two instances never double-run the same work.
   * Returns { ran, result }.
   */
  async function runIfLeader(fn) {
    if (!leaderElection.isLeader()) {
      logger.debug?.('Skipping job tick — not the leader', { job: jobName });
      return { ran: false };
    }
    return { ran: true, result: await fn() };
  }

  return {
    start,
    stop,
    runIfLeader,
    getHealth,
    getLeaderElection,
    jobName,
    underlyingJob: job,
  };
}

module.exports = { makeLeaderAwareJob };

