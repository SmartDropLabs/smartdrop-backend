const Redis = require('ioredis');
const config = require('../config');
const logger = require('../logger');
const Semaphore = require('../utils/semaphore');
const { DEFAULT_TTL_SECONDS } = require('../cache/constants');

const MAX_RETRIES = 10;
const RETRY_DELAY_MS = 1000;
const CONNECT_TIMEOUT_MS = 5000;
const COMMAND_TIMEOUT_MS = 3000;
const COMMAND_QUEUE_WARN_THRESHOLD = parseInt(process.env.REDIS_COMMAND_QUEUE_WARN_THRESHOLD, 10) || 100;
const COMMAND_QUEUE_BACKPRESSURE_THRESHOLD = parseInt(process.env.REDIS_COMMAND_QUEUE_BACKPRESSURE_THRESHOLD, 10) || 500;

let client = null;
let reconnectAttempts = 0;

// Concurrency limiter to prevent Redis connection pool exhaustion (issue #249).
// Limits concurrent in-flight Redis commands to prevent queue buildup.
const MAX_CONCURRENT_OPS = parseInt(process.env.REDIS_MAX_CONCURRENT_OPS, 10) || 50;
const operationSemaphore = new Semaphore(MAX_CONCURRENT_OPS);

// In-process cache lookup counters (issue #680). Incremented by get() and
// mget() only; exposed via getCacheStats() and exported to Prometheus by
// src/metrics/index.js.
const cacheStats = { hits: 0, misses: 0 };

const consecutiveQueueWarningsByCaller = new Map();

function _checkQueueBackpressure(caller) {
  const queueLen = getCommandQueueLength();
  const previousWarnings = consecutiveQueueWarningsByCaller.get(caller) || 0;
  const consecutiveWarnings = previousWarnings + 1;
  if (queueLen > COMMAND_QUEUE_BACKPRESSURE_THRESHOLD) {
    consecutiveQueueWarningsByCaller.set(caller, consecutiveWarnings);
    if (consecutiveWarnings % 10 === 1) {
      logger.error('Redis command queue critically deep — backpressure active', {
        queue_length: queueLen,
        threshold: COMMAND_QUEUE_BACKPRESSURE_THRESHOLD,
        caller,
        consecutive_warnings: consecutiveWarnings,
      });
    }
    return true;
  }
  if (queueLen > COMMAND_QUEUE_WARN_THRESHOLD) {
    consecutiveQueueWarningsByCaller.set(caller, consecutiveWarnings);
    if (consecutiveWarnings % 5 === 1) {
      logger.warn('Redis command queue depth high', {
        queue_length: queueLen,
        threshold: COMMAND_QUEUE_WARN_THRESHOLD,
        caller,
      });
    }
    return false;
  }
  if (previousWarnings > 0) {
    logger.info('Redis command queue depth recovered', { queue_length: queueLen, caller });
    consecutiveQueueWarningsByCaller.delete(caller);
  }
  return false;
}

function getClient() {
  // Issue #366: 'end' is ioredis's terminal state — reached after .quit()/
  // .disconnect(true), or after retryStrategy() returns null (MAX_RETRIES
  // exceeded, see below). A client in 'end' will never reconnect on its
  // own and rejects every command immediately with "Connection is closed."
  // Transient states ('connecting', 'reconnecting', 'close') are left
  // alone — enableOfflineQueue: true already buffers commands through
  // those and flushes them once the client reaches 'ready' again, so
  // discarding the client there would just churn connections for no
  // benefit.
  if (client && client.status === 'end') {
    logger.warn('Redis client reached terminal "end" state, discarding and reconnecting', {
      reconnectAttempts,
    });
    client = null;
  }

  if (!client) {
    client = new Redis(config.redis.url, {
      lazyConnect: true,
      enableOfflineQueue: true,
      connectTimeout: CONNECT_TIMEOUT_MS,
      commandTimeout: COMMAND_TIMEOUT_MS,
      retryStrategy(times) {
        if (times > MAX_RETRIES) {
          logger.error('Redis max reconnection attempts reached', { attempts: times });
          return null;
        }
        const delay = Math.min(times * RETRY_DELAY_MS, 30000);
        logger.warn('Redis reconnecting', { attempt: times, delayMs: delay });
        return delay;
      },
      maxRetriesPerRequest: 3,
    });

    client.on('error', (err) => {
      reconnectAttempts++;
      logger.error('Redis connection error', { error: err.message, reconnectAttempts });
    });
    client.on('connect', () => {
      reconnectAttempts = 0;
      logger.info('Redis connected');
    });
    client.on('ready', () => {
      reconnectAttempts = 0;
      logger.info('Redis ready');
    });
    client.on('close', () => {
      logger.warn('Redis connection closed');
    });
    client.connect().catch(() => {});
  }
  return client;
}

function isConnected() {
  return client !== null && client.status === 'ready';
}

function getCommandQueueLength() {
  if (!client) return 0;
  return client.commandQueue ? client.commandQueue.length : 0;
}

function getConcurrencyStats() {
  return {
    active: operationSemaphore.active,
    waiting: operationSemaphore.waiting,
    available: operationSemaphore.available,
    max: MAX_CONCURRENT_OPS,
  };
}

/**
 * Snapshot of cache lookup counters since process start (issue #680).
 * A hit is a lookup that returned a real value; a miss is one that returned
 * null/undefined or a value that failed JSON.parse.
 *
 * @returns {{hits: number, misses: number}}
 */
function getCacheStats() {
  return { hits: cacheStats.hits, misses: cacheStats.misses };
}

/**
 * Records one lookup outcome. Only the parsed result decides hit vs miss,
 * so a stored JSON null counts as a miss, matching what callers receive.
 *
 * @param {*} value - Parsed value (or null when the lookup missed)
 * @returns {*} The same value, for convenient return
 */
function _recordLookup(value) {
  if (value === null || value === undefined) {
    cacheStats.misses++;
  } else {
    cacheStats.hits++;
  }
  return value;
}

async function get(key) {
  const release = await operationSemaphore.acquire(5000);
  try {
    _checkQueueBackpressure('get');
    const redis = getClient();
    const data = await redis.get(key);
    if (!data) return _recordLookup(null);
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch (err) {
      // Every write path (set()) serializes via JSON.stringify, so a value
      // that fails to parse here is corrupt, not a legitimate raw string —
      // returning it as-is would hand callers an unexpected type (#325).
      logger.warn('Cached value failed JSON.parse, treating as cache miss', {
        key,
        error: err.message,
      });
      return _recordLookup(null);
    }
    return _recordLookup(parsed);
  } finally {
    release();
  }
}

/**
 * Batched sibling of get() (issue #357): fetches N keys in a single MGET
 * round trip instead of N separate GETs.
 *
 * Returns the parsed values in the same order as `keys`. A missing or
 * unparsable entry is `null` — exactly what get() hands back for that key —
 * so callers can map positions without caring which keys were hits.
 */
async function mget(keys) {
  if (!Array.isArray(keys) || keys.length === 0) return [];
  const release = await operationSemaphore.acquire(5000);
  try {
    _checkQueueBackpressure('mget');
    const redis = getClient();
    const raw = await redis.mget(...keys);
    return raw.map((value, i) => {
      if (!value) return _recordLookup(null);
      try {
        return _recordLookup(JSON.parse(value));
      } catch (err) {
        // Same contract as get(): a value that fails to parse is corrupt,
        // not a legitimate raw string, so it's reported as a cache miss.
        logger.warn('Cached value failed JSON.parse, treating as a cache miss', {
          key: keys[i],
          error: err.message,
        });
        return _recordLookup(null);
      }
    });
  } finally {
    release();
  }
}

async function set(key, value, ttlSeconds) {
  const release = await operationSemaphore.acquire(5000);
  try {
    _checkQueueBackpressure('set');
    const redis = getClient();
    let serialized;
    try {
      serialized = JSON.stringify(value);
    } catch (err) {
      logger.error('cache.set: value is not JSON-serializable', {
        key,
        error: err.message,
      });
      return;
    }
    if (ttlSeconds) {
      await redis.setex(key, ttlSeconds, serialized);
    } else {
      await redis.set(key, serialized);
    }
  } finally {
    release();
  }
}

async function del(key) {
  const release = await operationSemaphore.acquire(5000);
  try {
    const redis = getClient();
    await redis.del(key);
  } finally {
    release();
  }
}

/**
 * Bulk delete operation for cache invalidation on batch updates (#564).
 * Invalidates multiple cache keys in parallel while respecting concurrency limits.
 *
 * @param {string[]} keys - Array of cache keys to delete
 * @returns {Promise<number>} Number of keys deleted
 */
async function delMany(keys) {
  if (!Array.isArray(keys) || keys.length === 0) return 0;
  const release = await operationSemaphore.acquire(5000);
  try {
    const redis = getClient();
    return await redis.del(...keys);
  } finally {
    release();
  }
}

async function disconnect() {
  if (client) {
    await client.quit();
    client = null;
  }
}

/**
 * Read-through cache with stampede protection (#614).
 *
 * A bare get() → miss → fetch → set() lets every concurrent request that
 * misses an expired key hit the database at once. getOrSet() routes the miss
 * through src/cache/stampede.js: in-process calls for the same key share one
 * fetch, and across processes a short Redis lock lets one caller refresh
 * while the others wait briefly and re-read. Prefer it over hand-rolled
 * get/set pairs for anything expensive to recompute.
 *
 * @param {string} key
 * @param {() => Promise<*>} fetchFn - Loads the value on a miss
 * @param {number} [ttlSeconds=DEFAULT_TTL_SECONDS]
 * @param {Object} [options] - Passed through to fetchWithLock
 */
async function getOrSet(key, fetchFn, ttlSeconds = DEFAULT_TTL_SECONDS, options = {}) {
  // Required lazily: stampede.js itself requires this module.
  const { fetchWithLock } = require('../cache/stampede');
  return fetchWithLock(key, fetchFn, { ...options, ttlSeconds });
}

/**
 * Build a namespaced cache key such as `price:XLM` or `user:42` (#851) so keys
 * from different services cannot collide.
 * @param {string} namespace - e.g. 'price', 'user'
 * @param {...(string|number)} parts - key segments joined with ':'
 * @returns {string}
 */
function namespacedKey(namespace, ...parts) {
  if (typeof namespace !== 'string' || !/^[a-z][a-z0-9_-]*$/i.test(namespace)) {
    throw new Error('cache namespace must be a non-empty alphanumeric string');
  }
  if (parts.length === 0 || parts.some((p) => p === undefined || p === null || p === '')) {
    throw new Error('cache key requires at least one non-empty part');
  }
  return `${namespace}:${parts.join(':')}`;
}

module.exports = {
  namespacedKey,
  get, mget, set, del, delMany, disconnect, getClient, isConnected,
  getCommandQueueLength, getConcurrencyStats, getCacheStats, getOrSet,
};
