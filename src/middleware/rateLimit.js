'use strict';

const cache = require('../services/cache');
const config = require('../config');
const logger = require('../logger');
const AppError = require('../errors/AppError');

/**
 * Sliding-window rate limiter backed by Redis INCR + EXPIRE (#613).
 *
 * A plain fixed window lets a client send `max` requests at the end of one
 * window and another `max` at the start of the next — a 2x burst at every
 * boundary. Each request is still counted in a fixed per-window bucket, but
 * the limit is checked against a sliding estimate: the current bucket plus
 * the previous bucket weighted by how much of it still overlaps the last
 * `windowSeconds`. Buckets live for two windows so the previous one is still
 * readable.
 *
 * Fails open if Redis is unreachable so a cache outage cannot lock out users.
 */
async function slidingWindowCount(redis, baseKey, windowSeconds) {
  const nowMs = Date.now();
  const windowMs = windowSeconds * 1000;
  const bucket = Math.floor(nowMs / windowMs);
  const key = `${baseKey}:${bucket}`;

  const current = await redis.incr(key);
  if (current === 1) {
    await redis.expire(key, windowSeconds * 2);
  }
  const previous = await readPreviousCount(redis, `${baseKey}:${bucket - 1}`);
  const elapsed = (nowMs - bucket * windowMs) / windowMs;
  const weighted = current + previous * (1 - elapsed);

  return { weighted, resetAt: (bucket + 1) * windowSeconds };
}

// A missing or unreadable previous bucket only loses the boundary smoothing;
// it must not turn into a fail-open for the request itself.
async function readPreviousCount(redis, key) {
  if (typeof redis.get !== 'function') return 0;
  try {
    const n = Number(await redis.get(key));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}
// Track consecutive Redis failures per keyPrefix to escalate log severity.
// Entries are timestamped and cleaned up periodically to prevent unbounded
// memory growth from keyPrefixes that stop receiving traffic (#284).
const consecutiveFailures = new Map(); // keyPrefix → { count, lastUpdate }
const FAILURE_ENTRY_TTL_MS = 5 * 60 * 1000; // 5 minutes
const CLEANUP_INTERVAL_MS = 60_000; // sweep every 60s

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of consecutiveFailures) {
    if (now - entry.lastUpdate > FAILURE_ENTRY_TTL_MS) {
      consecutiveFailures.delete(key);
    }
  }
}, CLEANUP_INTERVAL_MS).unref();

/**
 * Global IP-based rate limiter (#493).
 *
 * Applies a per-IP request limit to ALL requests, including unauthenticated
 * ones, to prevent distributed abuse and DoS attacks. Uses a more generous
 * limit than per-route limiters since it covers every endpoint.
 *
 * Mount as early as possible in the middleware chain so abusive IPs are
 * rejected before any expensive processing.
 */
function buildIpRateLimit({ windowSeconds = 60, max = 300, keyPrefix = 'ip-global' } = {}) {
  return buildRateLimit({ windowSeconds, max, keyPrefix });
}

function buildRateLimit({ windowSeconds, max, keyPrefix }) {
  if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) {
    throw new Error('windowSeconds must be a positive number');
  }
  if (!Number.isFinite(max) || max <= 0) {
    throw new Error('max must be a positive number');
  }
  if (!keyPrefix || typeof keyPrefix !== 'string') {
    throw new Error('keyPrefix is required');
  }

  return async function rateLimit(req, res, next) {
    // IP extraction: `req.ip` is derived from the socket address, or from
    // X-Forwarded-For only when Express `trust proxy` is configured. Do not
    // read X-Forwarded-For directly — untrusted clients can spoof it and
    // evade limits. When no address is available, all such requests share
    // one 'unknown' fallback bucket so they cannot bypass the limiter (#786).
    const identifier = req.ip || req.connection?.remoteAddress || 'unknown';
    const baseKey = `ratelimit:${keyPrefix}:${identifier}`;

    try {
      const redis = cache.getClient();
      const { weighted, resetAt } = await slidingWindowCount(redis, baseKey, windowSeconds);
      // Reset failure counter on success.
      consecutiveFailures.delete(keyPrefix);

      const remaining = Math.max(0, Math.floor(max - weighted));
      const retryAfterSeconds = Math.max(1, resetAt - Math.floor(Date.now() / 1000));
      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', String(remaining));
      res.setHeader('X-RateLimit-Reset', String(resetAt));
      if (weighted > max) {
        res.setHeader('Retry-After', String(retryAfterSeconds));
        return next(new AppError(
          'RATE_LIMITED',
          `Rate limit of ${max} requests per ${windowSeconds}s exceeded`,
          429,
          { limit: max, window_seconds: windowSeconds, retry_after_seconds: retryAfterSeconds },
        ));
      }
      return next();
    } catch (err) {
      const prev = consecutiveFailures.get(keyPrefix);
      const failures = (prev?.count || 0) + 1;
      consecutiveFailures.set(keyPrefix, { count: failures, lastUpdate: Date.now() });
      // First failure is a warning; 3+ consecutive failures escalate to error
      // so operators see persistent Redis issues in alerting.
      if (failures >= 3) {
        logger.error('Rate limit disabled — Redis error persists', {
          keyPrefix,
          consecutive_failures: failures,
          error: err.message,
        });
      } else {
        logger.warn('Rate limit fail-open due to cache error', { keyPrefix, error: err.message });
      }
      return next();
    }
  };
}

/**
 * Resolves the rate limit tier for an authenticated API key (issue #251).
 *
 * Keys created before tiers existed have no `tier` field, and keys can be
 * created with a tier that was later removed from configuration — both fall
 * back to the default tier rather than being locked out or given unlimited
 * capacity.
 */
function resolveTier(apiKey) {
  const tiers = config.apiKeyRateLimit.tiers;
  const requested = apiKey && typeof apiKey.tier === 'string' ? apiKey.tier : null;
  if (requested && Object.prototype.hasOwnProperty.call(tiers, requested)) {
    return { tier: requested, max: tiers[requested] };
  }
  const fallback = config.apiKeyRateLimit.defaultTier;
  return { tier: fallback, max: tiers[fallback] };
}

/**
 * Per-API-key sliding-window rate limiter (issues #251, #613).
 *
 * The generic `buildRateLimit` above meters every caller of a route into a
 * single IP-keyed bucket, so one abusive API key consumes the capacity of
 * every other key sharing that IP (which, behind a proxy or NAT, is all of
 * them). This limiter gives each key its own bucket, sized by the key's
 * tier, so noisy keys degrade only themselves.
 *
 * Must be mounted after `requireApiKey` — it reads `req.apiKey`. Requests
 * that arrive without an authenticated key are passed through untouched so
 * that public routes and the IP-keyed limiter keep their existing behaviour.
 *
 * Like `buildRateLimit`, it fails open on Redis errors: a cache outage must
 * not lock every API consumer out of the platform.
 */
function buildApiKeyRateLimit({ keyPrefix = 'apikey' } = {}) {
  if (!keyPrefix || typeof keyPrefix !== 'string') {
    throw new Error('keyPrefix is required');
  }

  return async function apiKeyRateLimit(req, res, next) {
    const apiKey = req.apiKey;
    if (!apiKey || !apiKey.id) return next();

    const windowSeconds = config.apiKeyRateLimit.windowSeconds;
    const { tier, max } = resolveTier(apiKey);
    const baseKey = `ratelimit:${keyPrefix}:${apiKey.id}`;
    const failureKey = `${keyPrefix}:by-key`;

    try {
      const redis = cache.getClient();
      const { weighted, resetAt } = await slidingWindowCount(redis, baseKey, windowSeconds);
      consecutiveFailures.delete(failureKey);

      const remaining = Math.max(0, Math.floor(max - weighted));
      const retryAfterSeconds = Math.max(1, resetAt - Math.floor(Date.now() / 1000));
      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', String(remaining));
      res.setHeader('X-RateLimit-Reset', String(resetAt));
      res.setHeader('X-RateLimit-Tier', tier);

      if (weighted > max) {
        res.setHeader('Retry-After', String(retryAfterSeconds));
        // key_id, not the key itself — the raw key never reaches logs.
        logger.warn('API key rate limit exceeded', {
          key_id: apiKey.id,
          tier,
          limit: max,
          window_seconds: windowSeconds,
        });
        return next(new AppError(
          'RATE_LIMITED',
          `Rate limit of ${max} requests per ${windowSeconds}s exceeded for the ${tier} tier`,
          429,
          {
            limit: max,
            tier,
            window_seconds: windowSeconds,
            retry_after_seconds: retryAfterSeconds,
          },
        ));
      }
      return next();
    } catch (err) {
      const prev = consecutiveFailures.get(failureKey);
      const failures = (prev?.count || 0) + 1;
      consecutiveFailures.set(failureKey, { count: failures, lastUpdate: Date.now() });
      if (failures >= 3) {
        logger.error('Per-key rate limit disabled — Redis error persists', {
          keyPrefix: failureKey,
          consecutive_failures: failures,
          error: err.message,
        });
      } else {
        logger.warn('Per-key rate limit fail-open due to cache error', {
          keyPrefix: failureKey,
          error: err.message,
        });
      }
      return next();
    }
  };
}

module.exports = buildRateLimit;
module.exports.buildRateLimit = buildRateLimit;
module.exports.buildIpRateLimit = buildIpRateLimit;
module.exports.buildApiKeyRateLimit = buildApiKeyRateLimit;
module.exports.resolveTier = resolveTier;
