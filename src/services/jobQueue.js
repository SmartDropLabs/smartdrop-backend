'use strict';

/**
 * Async job queue for offloading heavy tasks from the request path (#510).
 *
 * Provides a simple in-process job queue backed by Redis for persistence.
 * Heavy tasks (webhook dispatch, bulk operations, report generation) can
 * be enqueued and processed in the background, keeping HTTP requests fast.
 *
 * Usage:
 *   const jobQueue = require('../services/jobQueue');
 *   jobQueue.start();
 *   jobQueue.enqueue('webhook-dispatch', { eventType, eventId, data });
 */

const cache = require('./cache');
const logger = require('../logger');

const QUEUE_KEY = 'jobs:queue';
const QUEUE_KEY_HIGH = 'jobs:queue:high';
const QUEUE_KEY_LOW = 'jobs:queue:low';
const PROCESSING_KEY = 'jobs:processing';
const DEFAULT_CONCURRENCY = 5;
const DEFAULT_POLL_INTERVAL_MS = 1000;
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 5000;
// Jobs that exhaust their retries are kept here for manual review (#623)
// instead of being dropped. Capped and expiring so the list can't grow
// without bound if a downstream provider is down for a long time.
const DEAD_LETTER_KEY = 'jobs:dead';
const DEAD_LETTER_MAX = 1000;
const DEAD_LETTER_TTL_SECONDS = 30 * 24 * 60 * 60;
// A handler that runs longer than this is treated as failed. The job then goes
// through the normal retry path, and its concurrency slot is freed (#699).
const DEFAULT_JOB_TIMEOUT_MS = 60 * 1000;
// If a worker crashes after rpoplpush moves a job into PROCESSING_KEY but
// before it removes it, the job is stuck there forever with nothing to pick
// it back up (#812). A lease/visibility-timeout sweep reclaims any entry
// that has sat in PROCESSING_KEY longer than this.
const PROCESSING_VISIBILITY_TIMEOUT_MS = 5 * 60 * 1000;
const PROCESSING_META_KEY = 'jobs:processing:meta';

class JobTimeoutError extends Error {
  constructor(type, ms) {
    super(`Job ${type} timed out after ${ms}ms`);
    this.name = 'JobTimeoutError';
  }
}

/**
 * Reject if `promise` has not settled within `ms`. A value of 0 or less
 * disables the timeout. The timer is cleared once the promise settles.
 * Note: a timed-out handler is not cancelled; it may still finish in the
 * background, so handlers should be idempotent.
 */
function withTimeout(promise, ms, type) {
  if (!(ms > 0)) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new JobTimeoutError(type, ms)), ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

class JobQueue {
  constructor() {
    this.handlers = new Map();
    this.running = false;
    this.timer = null;
    this.concurrency = DEFAULT_CONCURRENCY;
    this.defaultTimeoutMs = DEFAULT_JOB_TIMEOUT_MS;
    this.activeJobs = 0;
    this.stats = {
      enqueued: 0,
      processed: 0,
      failed: 0,
      retried: 0,
      deadLettered: 0,
    };
  }

  /**
   * Register a handler for a job type.
   * @param {string} type - Job type identifier
   * @param {Function} handler - Async (job) => result
   */
  register(type, handler) {
    this.handlers.set(type, handler);
    logger.info(`Job handler registered: ${type}`);
  }

  /**
   * Set the timeout applied to jobs that do not set their own (#699).
   * @param {number} ms - Milliseconds; 0 disables the default timeout
   */
  setDefaultTimeout(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
      throw new Error('setDefaultTimeout expects a non-negative number of milliseconds');
    }
    this.defaultTimeoutMs = ms;
  }

  /**
   * Enqueue a job for background processing with optional priority support (#624).
   * @param {string} type - Job type
   * @param {Object} data - Job payload
   * @param {Object|number} [options] - Options or priority level
   * @returns {string} Job ID
   */
  async enqueue(type, data = {}, options = {}) {
    const priority = typeof options === 'number'
      ? options
      : (options?.priority ?? data?.priority ?? 0);
    const timeoutMs = options && typeof options === 'object' ? options.timeoutMs : undefined;
    const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const job = {
      id: jobId,
      type,
      data,
      priority,
      timeoutMs,
      attempts: 0,
      maxRetries: MAX_RETRIES,
      enqueuedAt: new Date().toISOString(),
    };

    const queueKey = (priority > 0 || priority === 'high')
      ? QUEUE_KEY_HIGH
      : (priority < 0 || priority === 'low')
      ? QUEUE_KEY_LOW
      : QUEUE_KEY;

    const redis = cache.getClient();
    await redis.lpush(queueKey, JSON.stringify(job));
    this.stats.enqueued++;
    logger.debug(`Job enqueued: ${type} (${jobId}) [priority=${priority}]`);
    return jobId;
  }

  /**
   * Add a job to the queue with priority support (#624).
   * @param {Object} job - { type, data, priority }
   * @param {Object} [options] - { priority }
   * @returns {string} Job ID
   */
  async add(job, options = {}) {
    const type = job.type || job.name || 'default';
    const data = job.data !== undefined ? job.data : job;
    const priority = options.priority !== undefined ? options.priority : (job.priority || 0);
    return this.enqueue(type, data, { priority });
  }

  /**
   * Start processing jobs from the queue.
   */
  start(concurrency = DEFAULT_CONCURRENCY, pollIntervalMs = DEFAULT_POLL_INTERVAL_MS) {
    if (this.running) return;
    this.running = true;
    this.concurrency = concurrency;
    this.timer = setInterval(() => this._processNext(), pollIntervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
    logger.info(`Job queue started (concurrency=${concurrency}, poll=${pollIntervalMs}ms)`);
  }

  /**
   * Stop processing jobs.
   */
  stop() {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logger.info('Job queue stopped');
    }
  }

  async _processNext() {
    if (!this.running || this.activeJobs >= this.concurrency) return;

    await this._recoverStaleJobs();

    const redis = cache.getClient();
    // Prioritized drain: check high-priority queue first, then default, then low-priority (#624)
    const queues = [QUEUE_KEY_HIGH, QUEUE_KEY, QUEUE_KEY_LOW];
    let raw = null;
    for (const q of queues) {
      raw = await redis.rpoplpush(q, PROCESSING_KEY);
      if (raw) break;
    }
    if (!raw) return;

    // Record when this entry entered PROCESSING_KEY so a stale sweep can
    // tell a worker died mid-job from one still legitimately running (#812).
    await redis.hset(PROCESSING_META_KEY, raw, String(Date.now()));

    let job;
    try {
      job = JSON.parse(raw);
    } catch {
      await redis.lrem(PROCESSING_KEY, 1, raw);
      await redis.hdel(PROCESSING_META_KEY, raw);
      return;
    }

    this.activeJobs++;
    try {
      await this._executeJob(job);
    } finally {
      this.activeJobs--;
      await redis.lrem(PROCESSING_KEY, 1, raw);
      await redis.hdel(PROCESSING_META_KEY, raw);
    }
  }

  /**
   * Reclaim entries left in PROCESSING_KEY past the visibility timeout,
   * i.e. jobs whose worker crashed before it could remove them (#812).
   * Moves each back onto the default queue for a retry and clears its
   * lease metadata. Safe to call on every poll tick; a no-op when nothing
   * is stale.
   */
  async _recoverStaleJobs() {
    const redis = cache.getClient();
    const entries = await redis.lrange(PROCESSING_KEY, 0, -1);
    if (!entries.length) return;

    const now = Date.now();
    for (const raw of entries) {
      const startedAt = Number(await redis.hget(PROCESSING_META_KEY, raw));
      if (!startedAt || now - startedAt < PROCESSING_VISIBILITY_TIMEOUT_MS) continue;

      const removed = await redis.lrem(PROCESSING_KEY, 1, raw);
      await redis.hdel(PROCESSING_META_KEY, raw);
      if (!removed) continue;

      logger.warn('Reclaiming stale processing job (worker likely crashed)', {
        ageMs: now - startedAt,
      });
      await redis.lpush(QUEUE_KEY, raw);
    }
  }

  async _executeJob(job) {
    const handler = this.handlers.get(job.type);
    if (!handler) {
      logger.warn(`No handler for job type: ${job.type}`, { jobId: job.id });
      this.stats.failed++;
      return;
    }

    try {
      await withTimeout(handler(job), job.timeoutMs ?? this.defaultTimeoutMs, job.type);
      this.stats.processed++;
      logger.debug(`Job completed: ${job.type} (${job.id})`);
    } catch (err) {
      job.attempts++;
      this.stats.failed++;

      if (job.attempts < job.maxRetries) {
        this.stats.retried++;
        logger.warn(`Job failed, retrying (${job.attempts}/${job.maxRetries})`, {
          jobId: job.id,
          type: job.type,
          error: err.message,
        });
        // Re-enqueue with incremented attempt count and preserved priority after a delay (#624)
        const targetQueue = (job.priority > 0 || job.priority === 'high')
          ? QUEUE_KEY_HIGH
          : (job.priority < 0 || job.priority === 'low')
          ? QUEUE_KEY_LOW
          : QUEUE_KEY;
        setTimeout(async () => {
          try {
            const redis = cache.getClient();
            await redis.lpush(targetQueue, JSON.stringify(job));
          } catch (requeueErr) {
            logger.error('Failed to requeue job', { jobId: job.id, error: requeueErr.message });
          }
        }, RETRY_DELAY_MS);
      } else {
        logger.error(`Job failed permanently after ${job.attempts} attempts`, {
          jobId: job.id,
          type: job.type,
          error: err.message,
        });
        await this._deadLetter(job, err);
      }
    }
  }

  /**
   * Record a permanently failed job in the dead-letter list (#623).
   * Never throws: losing the DLQ entry must not crash the worker.
   */
  async _deadLetter(job, err) {
    try {
      const redis = cache.getClient();
      const entry = {
        job,
        error: err && err.message ? err.message : String(err),
        failedAt: new Date().toISOString(),
      };
      await redis.lpush(DEAD_LETTER_KEY, JSON.stringify(entry));
      await redis.ltrim(DEAD_LETTER_KEY, 0, DEAD_LETTER_MAX - 1);
      await redis.expire(DEAD_LETTER_KEY, DEAD_LETTER_TTL_SECONDS);
      this.stats.deadLettered++;
    } catch (dlqErr) {
      logger.error('Failed to dead-letter job', { jobId: job.id, error: dlqErr.message });
    }
  }

  /**
   * Most recent dead-lettered jobs, newest first, optionally filtered by type.
   * @param {Object} [options]
   * @param {string} [options.type] - Only return jobs of this type
   * @param {number} [options.limit=100] - Maximum entries to return
   */
  async getDeadLetters({ type, limit = 100 } = {}) {
    const redis = cache.getClient();
    const raw = await redis.lrange(DEAD_LETTER_KEY, 0, DEAD_LETTER_MAX - 1);
    const entries = [];
    for (const item of raw) {
      try {
        const entry = JSON.parse(item);
        if (!type || entry.job?.type === type) entries.push(entry);
      } catch {
        // Skip a corrupt entry rather than failing the whole listing.
      }
      if (entries.length >= limit) break;
    }
    return entries;
  }

  /**
   * Get queue statistics.
   */
  getStats() {
    return { ...this.stats, active: this.activeJobs, running: this.running };
  }
}

// Singleton instance
const jobQueue = new JobQueue();
module.exports = jobQueue;
module.exports.QUEUE_KEY = QUEUE_KEY;
module.exports.QUEUE_KEY_HIGH = QUEUE_KEY_HIGH;
module.exports.QUEUE_KEY_LOW = QUEUE_KEY_LOW;
module.exports.DEAD_LETTER_KEY = DEAD_LETTER_KEY;
module.exports.DEAD_LETTER_MAX = DEAD_LETTER_MAX;
