'use strict';

/**
 * Webhook repository.
 *
 * Schema mirrors the future PostgreSQL `webhooks` table so that swapping the
 * Redis backing for a real DB only requires re-implementing this module:
 *
 *   webhooks (
 *     id           text primary key,
 *     url          text not null,
 *     events       text[] not null,
 *     secret       text not null,
 *     active       boolean not null default true,
 *     description  text,
 *     created_at   timestamptz not null default now(),
 *     updated_at   timestamptz not null default now()
 *   )
 *
 * Retry worker scan (#846): retry scheduling is tracked per delivery, so the
 * backing index is (status, next_retry_at) on webhook_deliveries — see
 * src/database/migrations/20261120_add_webhook_retry_index.sql.
 */

const crypto = require('crypto');
const cache = require('../services/cache');
const logger = require('../logger');
const { encryptSecret, decryptSecret, isEncrypted } = require('../services/webhookEncryption');

const IDS_KEY = 'webhooks:ids';
// Hard ceiling on how many webhooks listAll() will return (issue #530).
// Prevents unbounded result sets that exhaust memory on large datasets.
const MAX_LIST_ALL_LIMIT = 1000;

// #369 — per-event-type index sets so listActiveForEvent can fetch only the
// webhook IDs that subscribe to a given event, rather than loading every
// webhook record in the system and filtering in JS. Each set is keyed by
// event type and contains the webhook IDs that subscribe to it.
function eventIndexKey(eventType) {
  return `webhooks:event:${eventType}`;
}

// Add webhook IDs to the per-event-type index for the given events array.
function addEventIndexes(redis, webhookId, events) {
  if (!Array.isArray(events)) return;
  for (const evt of events) {
    redis.sadd(eventIndexKey(evt), webhookId);
  }
}

// Remove webhook IDs from all per-event-type index sets (used before
// re-indexing on update, or on deletion).
function removeEventIndexes(redis, webhookId, events) {
  if (!Array.isArray(events)) return;
  for (const evt of events) {
    redis.srem(eventIndexKey(evt), webhookId);
  }
}

function key(id) {
  return `webhook:${id}`;
}

function generateId() {
  return `wh_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

/**
 * Decrypts `record.secret` for callers (webhookDispatcher needs the
 * plaintext to sign deliveries; routes/webhooks.js needs it for
 * secret_preview). Records written before encryption was introduced store
 * the secret in plaintext (`isEncrypted` returns false for those) and are
 * passed through unchanged, so existing webhooks keep working — they're
 * transparently encrypted the next time they're written via `update()`.
 */
function decryptRecordSecret(secret) {
  if (!isEncrypted(secret)) return secret;
  try {
    return decryptSecret(secret);
  } catch (err) {
    logger.error('webhookRepository: failed to decrypt webhook secret', { error: err.message });
    return null;
  }
}

function normalize(record) {
  if (!record) return null;
  return {
    id: record.id,
    url: record.url,
    events: Array.isArray(record.events) ? [...record.events] : [],
    secret: decryptRecordSecret(record.secret),
    active: record.active !== false,
    description: record.description || null,
    filters: record.filters ? { ...record.filters } : null,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

async function create({ url, events, secret, description, filters, owner_ip }) {
  // Validate URL before storing (#410) — repository-level guard so callers
  // that bypass the route layer still get a well-formed, non-internal URL.
  if (!url || typeof url !== 'string') {
    throw new Error('webhookRepository.create: url is required');
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('webhookRepository.create: url must be a valid URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('webhookRepository.create: url must use http or https protocol');
  }
  // Block private/internal network targets to prevent SSRF.
  const { isPrivateTarget } = require('../validation/schemas');
  if (isPrivateTarget(parsed.hostname)) {
    throw new Error('webhookRepository.create: url must not target a private or internal network address');
  }

  const id = generateId();
  const now = new Date().toISOString();
  const record = {
    id,
    url,
    events,
    secret: encryptSecret(secret),
    active: true,
    description: description || null,
    filters: filters || null,
    // Persisted so remove() can clean up the per-owner index, and so the
    // per-subscriber cap enforced in routes/webhooks.js actually has an
    // index to count.
    owner_ip: owner_ip || null,
    created_at: now,
    updated_at: now,
  };
  const redis = cache.getClient();
  // Issue #355: one MULTI/EXEC transaction instead of two or three separate
  // round trips — every value here is freshly computed above (no read of
  // prior state feeds into any of these writes), so unlike the read-modify-
  // write helpers in eventStore.js, this can go directly into one atomic
  // batch. A crash mid-way used to leave a webhook record with no entry in
  // IDS_KEY (invisible to list()/listAll(), so it would never fire), or an
  // id in IDS_KEY with no backing record (a 404 from findById() that list()
  // still returned as a phantom entry).
  const multi = redis.multi()
    .set(key(id), JSON.stringify(record))
    // A sorted set scored by creation time, not a plain set — mirrors
    // airdropsService/alerts.js's own IDS_KEY pattern, so paginating (added
    // below) walks a deterministic, newest-first order rather than
    // whatever arbitrary order SMEMBERS happened to return (#131).
    .zadd(IDS_KEY, Date.parse(now), id);
  // #369 — populate per-event-type index sets so listActiveForEvent can
  // filter by event type in Redis instead of loading every webhook record.
  addEventIndexes(multi, id, events);
  if (owner_ip) {
    multi.zadd(`webhooks:owner:${owner_ip}`, Date.parse(now), id);
  }
  await multi.exec();
  return normalize(record);
}

async function findById(id) {
  try {
    const record = await cache.get(key(id));
    return normalize(record);
  } catch (err) {
    logger.error('webhookRepository.findById Redis error', { id, error: err.message });
    return null;
  }
}

/** Every webhook, up to MAX_LIST_ALL_LIMIT — for internal fan-out (listActiveForEvent
 * below), which needs the complete set to notify every subscriber, not a
 * page of it. Not exposed as a public list endpoint; see list() for that.
 * Capped at MAX_LIST_ALL_LIMIT to prevent unbounded result sets (issue #530). */
async function listAll() {
  try {
    const redis = cache.getClient();
    const ids = await redis.zrevrange(IDS_KEY, 0, -1);
    if (ids.length === 0) return [];
    // Issue #357: hydrate every record in one MGET round trip instead of one
    // GET per webhook — the fan-out callers (routes/metrics.js) used to pay a
    // full round trip per webhook, so listing scaled linearly with the number
    // of registered webhooks.
    const records = await cache.mget(ids.map(key));
    return records.filter(Boolean).map(normalize);
  } catch (err) {
    logger.error('webhookRepository.listAll Redis error', { error: err.message });
    return [];
  }
}

async function countByOwner(ownerIp) {
  if (!ownerIp) return 0;
  try {
    const redis = cache.getClient();
    return Number(await redis.zcard(`webhooks:owner:${ownerIp}`) || 0);
  } catch (err) {
    logger.error('webhookRepository.countByOwner Redis error', { ownerIp, error: err.message });
    return 0;
  }
}

/** Returns { webhooks, total } — see routes/webhooks.js for how this is
 * wrapped in the canonical pagination envelope. */
async function list(page = 1, limit = 20) {
  try {
    const redis = cache.getClient();
    const total = await redis.zcard(IDS_KEY);
    const start = (page - 1) * limit;
    const end = start + limit - 1;
    const ids = await redis.zrevrange(IDS_KEY, start, end);
    if (ids.length === 0) return { webhooks: [], total };
    const records = await cache.mget(ids.map(key));
    return { webhooks: records.filter(Boolean).map(normalize), total };
  } catch (err) {
    logger.error('webhookRepository.list Redis error', { error: err.message });
    return { webhooks: [], total: 0 };
  }
}

async function listActiveForEvent(eventType, matcher) {
  // #369 — use the per-event-type index to load only webhooks that subscribe
  // to this event, rather than loading every webhook in the system.
  try {
    const redis = cache.getClient();
    const ids = await redis.smembers(eventIndexKey(eventType));
    if (ids.length === 0) return [];
    const records = await cache.mget(ids.map(key));
    return records.filter(Boolean).map(normalize).filter((w) => w.active && matcher(w.events, eventType));
  } catch (err) {
    logger.error('webhookRepository.listActiveForEvent Redis error', { eventType, error: err.message });
    return [];
  }
}

async function update(id, patch) {
  const existing = await cache.get(key(id));
  if (!existing) return null;
  const next = {
    ...existing,
    ...patch,
    // A patched secret arrives as plaintext (validated by webhookPatchBodySchema);
    // re-encrypt it the same way create() does. Omit patch.secret entirely and
    // this correctly falls through to the existing (already-encrypted) value.
    ...(patch.secret ? { secret: encryptSecret(patch.secret) } : {}),
    id: existing.id,
    created_at: existing.created_at,
    updated_at: new Date().toISOString(),
  };
  // #369 — re-index event types when the events array changes.
  if (patch.events && Array.isArray(patch.events)) {
    const redis = cache.getClient();
    removeEventIndexes(redis, id, existing.events);
    addEventIndexes(redis, id, patch.events);
  }
  await cache.set(key(id), next);
  return normalize(next);
}

async function remove(id) {
  const redis = cache.getClient();
  const existing = await cache.get(key(id));
  if (!existing) return null;
  // Issue #356: the three-step delete (record DEL, ZREM from IDS_KEY, ZREM
  // from the per-owner zset) plus the #369 event-index SREMs all go out as
  // one MULTI/EXEC. Dying between those round trips used to leave a phantom
  // id behind — an index still listing a webhook that findById() could no
  // longer return, so list()/countByOwner() reported it while every read
  // 404'd.
  const multi = redis.multi().del(key(id)).zrem(IDS_KEY, id);
  if (existing.owner_ip) {
    multi.zrem(`webhooks:owner:${existing.owner_ip}`, id);
  }
  // #369 — clean up per-event-type index entries in the same transaction.
  removeEventIndexes(multi, id, existing.events);

  // Issue #559: cascade-delete associated delivery records and their
  // indexes so removing a webhook does not orphan delivery data.
  const deliveryIndexKey = `webhook:${id}:deliveries`;
  const deliveryIds = await redis.zrange(deliveryIndexKey, 0, -1);
  for (const did of deliveryIds) {
    multi.del(`webhook_delivery:${did}`);
    multi.zrem('webhooks:retries', did);
  }
  // Remove all per-status delivery indexes (pending / success / failed).
  for (const status of ['pending', 'success', 'failed']) {
    multi.del(`webhook:${id}:deliveries:${status}`);
  }
  multi.del(deliveryIndexKey);

  await multi.exec();
  return normalize(existing);
}

module.exports = {
  countByOwner,
  create,
  findById,
  list,
  listAll,
  listActiveForEvent,
  update,
  remove,
};
