require('dotenv').config();

const path = require('path');
const { cleanEnv, makeValidator, num, port, str, url } = require('envalid');

const stellarAddress = makeValidator((input) => {
  if (!/^G[A-Z0-9]{55}$/.test(input)) {
    throw new Error('must be a valid Stellar public key');
  }
  return input;
});

function parseWatchedAssets(input) {
  if (!input || !input.trim()) return [];

  const seen = new Set();
  return input
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [code, issuer, extra] = entry.split(':');

      if (extra !== undefined) {
        throw new Error(`invalid asset "${entry}"; expected CODE or CODE:ISSUER`);
      }

      if (!/^[A-Z0-9]{1,12}$/.test(code)) {
        throw new Error(`invalid asset code "${code}"; expected 1-12 uppercase alphanumeric characters`);
      }

      if (issuer !== undefined && !/^G[A-Z0-9]{55}$/.test(issuer)) {
        throw new Error(`invalid issuer for "${code}"; expected a Stellar public key`);
      }

      const asset = { code, issuer: issuer || null };
      const key = asset.issuer ? `${asset.code}:${asset.issuer}` : asset.code;
      if (seen.has(key)) return null;
      seen.add(key);
      return asset;
    })
    .filter(Boolean);
}

const watchedAssets = makeValidator(parseWatchedAssets);

const positiveInteger = makeValidator((input) => {
  const value = Number(input);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error('must be a positive integer');
  }
  return value;
});

// #860 — parses an env knob into a positive integer clamped to [min, max].
// Invalid or out-of-range values fall back to the provided default rather
// than silently coercing to NaN/0 the way a bare `parseInt(...) || default`
// would for values like 0.
function parseBoundedPositiveInt(raw, fallback, min, max) {
  const value = parseInt(raw, 10);
  if (!Number.isFinite(value) || value < min || value > max) return fallback;
  return value;
}

const optionalHttpUrl = makeValidator((input) => {
  const value = String(input || '').trim();
  if (!value) return '';
  const parsed = new URL(value);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('must be an http or https URL');
  }
  return parsed.toString().replace(/\/+$/, '');
});

const databaseDevDefault =
  process.env.NODE_ENV === 'test'
    ? 'postgres://localhost/smartdrop_test'
    : 'postgres://localhost/smartdrop';

function parseTrustProxy(value, nodeEnv) {
  if (value === undefined || value === '') {
    return nodeEnv === 'production' ? 'loopback' : false;
  }
  const trimmed = String(value).trim().toLowerCase();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  const numVal = Number(trimmed);
  if (!Number.isNaN(numVal)) return numVal;
  return value;
}

const rawEnv = {
  ...process.env,
  NODE_ENV: process.env.NODE_ENV || 'development',
};

// #735 — environment-specific defaults so development is convenient and
// production is locked down without requiring explicit env vars for every knob.
const envDefaults = {
  development: { apiDocsEnabled: true, debug: true },
  test: { apiDocsEnabled: false, debug: false },
  production: { apiDocsEnabled: false, debug: false },
};
const activeDefaults = envDefaults[rawEnv.NODE_ENV] || envDefaults.development;

const env = cleanEnv(rawEnv, {
  NODE_ENV: str({
    default: 'development',
    choices: ['development', 'test', 'production'],
  }),
  PORT: port({ default: 3000 }),
  REDIS_URL: url({ devDefault: 'redis://localhost:6379' }),
  DATABASE_URL: url({ devDefault: databaseDevDefault }),
  DATABASE_URL_ENCRYPTED: str({ default: '' }),
  STELLAR_HORIZON_URL: url({ default: 'https://horizon.stellar.org' }),
  SOROBAN_RPC_URL: url({ default: 'https://soroban-rpc.mainnet.stellar.gateway.fm' }),
  USDC_ISSUER: stellarAddress({
    default: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335AX2OBFLDTQLNUEHRGPTM6RIA',
  }),
  COINGECKO_API_KEY: str({ default: '' }),
  COINMARKETCAP_API_KEY: str({ default: '' }),
  INSTANCE_ID: str({ default: '' }),
  LEASE_TTL_MS: positiveInteger({ default: 15000 }),
  LEASE_RENEW_INTERVAL_MS: positiveInteger({ default: 5000 }),
  ADMIN_API_KEY: str({ default: '' }),
  BCRYPT_ROUNDS: positiveInteger({ default: 12 }),
  API_KEY_ROTATION_GRACE_SECONDS: num({ default: 0 }),
  // 32-byte AES-256 key for encrypting webhook secrets at rest (issue #145),
  // hex or base64 encoded. Empty in dev — webhookEncryption falls back to an
  // insecure fixed key and logs a warning; production must set this.
  WEBHOOK_SECRET_ENCRYPTION_KEY: str({ devDefault: '' }),
  DB_ENCRYPTION_KEY: str({ default: '' }),
  AIRDROP_CSV_MAX_BYTES: positiveInteger({ default: 5 * 1024 * 1024 }),
  AIRDROP_JSON_MAX_BYTES: positiveInteger({ default: 2 * 1024 * 1024 }),
  AIRDROP_RATELIMIT_WINDOW: positiveInteger({ default: 60 }),
  AIRDROP_RATELIMIT_MAX: positiveInteger({ default: 10 }),
  CORS_MAX_AGE_SECONDS: positiveInteger({ default: 86400 }),
  STATIC_ASSETS_DIR: str({ default: 'public' }),
  STATIC_CDN_URL: optionalHttpUrl({ default: '' }),
  STATIC_ASSETS_MAX_AGE_SECONDS: positiveInteger({ default: 31536000 }),
  PRICE_CACHE_TTL_SECONDS: num({ default: 60 }),
  PRICE_REFRESH_INTERVAL_SECONDS: num({ default: 30 }),
  PRICE_STALE_THRESHOLD_MINUTES: num({ default: 5 }),
  PRICE_ANOMALY_THRESHOLD_PCT: num({ default: 20 }),
  PRICE_MIN_SOURCES: num({ default: 2 }),
  PRICE_ANOMALY_ACTION: str({ default: 'warn', choices: ['warn', 'reject'] }),
  PRICE_SOURCE_PRIORITY: str({ default: '' }),
  PRICE_REFRESH_MAX_CYCLE_MS: num({ default: 90000 }),
  CIRCUIT_BREAKER_FAILURE_THRESHOLD: num({ default: 3 }),
  CIRCUIT_BREAKER_SUCCESS_THRESHOLD: num({ default: 1 }),
  CIRCUIT_BREAKER_TIMEOUT_MS: num({ default: 30000 }),
  PRICE_SOURCE_CIRCUIT_COOLDOWN_MS: num({ default: 15 * 60 * 1000 }),
  PRICE_SOURCE_CIRCUIT_REMINDER_MS: num({ default: 5 * 60 * 1000 }),
  AIRDROP_EXPIRY_CHECK_INTERVAL_SECONDS: num({ default: 60 }),
  AIRDROP_LEDGER_CACHE_TTL_MS: num({ default: 5000 }),
  AIRDROP_EXPIRY_SCAN_BATCH_SIZE: num({ default: 100 }),
  WATCHED_ASSETS: watchedAssets({ default: '' }),
  SENTRY_DSN: str({ default: '' }),
  LOG_LEVEL: str({
    default: 'info',
    choices: ['debug', 'info', 'warn', 'error'],
  }),
  // Requests slower than this get a distinct warn-level log line from
  // requestLogger.js, in addition to the routine per-request log (issue
  // #244) — so slow requests are greppable/alertable without external APM.
  SLOW_REQUEST_THRESHOLD_MS: num({ default: 1000 }),
  ROUTE_TIMEOUT_MS: num({ default: 30000 }),
  // Per-API-key rate limit tiers (issue #251). Each authenticated key is
  // metered in its own bucket sized by the key's tier, so one abusive key
  // can no longer exhaust the shared IP-keyed bucket for everybody else.
  API_KEY_RATELIMIT_WINDOW_SECONDS: positiveInteger({ default: 60 }),
  API_KEY_RATELIMIT_FREE_MAX: positiveInteger({ default: 100 }),
  API_KEY_RATELIMIT_PRO_MAX: positiveInteger({ default: 1000 }),
  API_KEY_RATELIMIT_ADMIN_MAX: positiveInteger({ default: 10000 }),
  // Issue #495 — cache warming startup behavior
  CACHE_WARM_ENABLED: str({ default: 'true' }),
  CACHE_WARM_TIMEOUT_MS: num({ default: 30000 }),
  CACHE_WARM_ENTRY_TIMEOUT_MS: num({ default: 10000 }),
  CACHE_WARM_MAX_ENTRIES: num({ default: 500 }),
  CACHE_WARM_CONCURRENCY: num({ default: 8 }),
  CACHE_WARM_JITTER_MS: num({ default: 0 }),
  CACHE_WARM_LOCK_TTL_MS: num({ default: 60000 }),
  DB_POOL_MIN: positiveInteger({ default: 2 }),
  DB_POOL_MAX: positiveInteger({ default: 10 }),
});

// Fail fast on missing required secrets with a single aggregated error
// listing every missing key, instead of surfacing them one at a time later.
const REQUIRED_SECRETS = ['ADMIN_API_KEY', 'WEBHOOK_SECRET_ENCRYPTION_KEY', 'DB_ENCRYPTION_KEY'];
if (env.NODE_ENV === 'production') {
  const missing = REQUIRED_SECRETS.filter((key) => !env[key]);
  if (missing.length > 0) {
    throw new Error(
      `Missing required configuration: ${missing.join(', ')}. ` +
        `Set the following environment variables: ${missing.join(', ')}`
    );
  }
}

const usdcIssuer = env.USDC_ISSUER;
const parsedWatchedAssets = Array.isArray(env.WATCHED_ASSETS)
  ? env.WATCHED_ASSETS
  : parseWatchedAssets(env.WATCHED_ASSETS);

const config = module.exports = {
  nodeEnv: env.NODE_ENV,
  port: env.PORT,
  debug: process.env.DEBUG !== undefined
    ? process.env.DEBUG === 'true'
    : activeDefaults.debug,
  apiDocs: {
    enabled: process.env.API_DOCS_ENABLED !== undefined
      ? process.env.API_DOCS_ENABLED !== 'false'
      : activeDefaults.apiDocsEnabled,
  },
  staticAssets: {
    directory: path.resolve(env.STATIC_ASSETS_DIR),
    cdnBaseUrl: env.STATIC_CDN_URL,
    maxAgeSeconds: env.STATIC_ASSETS_MAX_AGE_SECONDS,
  },
  databaseUrl: env.DATABASE_URL,
  databaseUrlEncrypted: env.DATABASE_URL_ENCRYPTED,
  database: {
    pool: {
      min: env.DB_POOL_MIN,
      max: env.DB_POOL_MAX,
    },
  },
  redis: {
    url: env.REDIS_URL,
  },
  stellar: {
    horizonUrl: env.STELLAR_HORIZON_URL,
    sorobanRpcUrl: env.SOROBAN_RPC_URL,
    usdcIssuer,
  },
  indexer: {
    enabled: process.env.INDEXER_ENABLED !== 'false',
    contractId: process.env.SMARTDROP_CONTRACT_ID || '',
    pollIntervalMs: parseInt(process.env.INDEXER_POLL_INTERVAL_MS, 10) || 5000,
    pollLimit: parseInt(process.env.INDEXER_POLL_LIMIT, 10) || 100,
    startLedger: parseInt(process.env.INDEXER_START_LEDGER, 10) || 0,
    // Adaptive polling and lag alerting (issue #255).
    maxPollIntervalMs: parseInt(process.env.INDEXER_MAX_POLL_INTERVAL_MS, 10) || 5 * 60 * 1000,
    backoffFactor: parseFloat(process.env.INDEXER_BACKOFF_FACTOR) || 2,
    lagAlertThreshold: parseInt(process.env.INDEXER_LAG_ALERT_THRESHOLD, 10) || 100,
  },
  coingecko: {
    apiKey: env.COINGECKO_API_KEY,
    baseUrl: 'https://api.coingecko.com/api/v3',
  },
  coinmarketcap: {
    apiKey: env.COINMARKETCAP_API_KEY,
    baseUrl: 'https://pro-api.coinmarketcap.com/v1',
    assetIssuerMap: {
      XLM: { symbol: 'XLM' },
      [`USDC:${usdcIssuer}`]: { id: 3408 },
    },
  },
  price: {
    cacheTtl: env.PRICE_CACHE_TTL_SECONDS,
    refreshInterval: env.PRICE_REFRESH_INTERVAL_SECONDS,
    staleThresholdMinutes: env.PRICE_STALE_THRESHOLD_MINUTES,
    anomalyThresholdPercent: env.PRICE_ANOMALY_THRESHOLD_PCT,
    minSources: env.PRICE_MIN_SOURCES,
    anomalyAction: env.PRICE_ANOMALY_ACTION,
    sourcePriority: env.PRICE_SOURCE_PRIORITY
      ? env.PRICE_SOURCE_PRIORITY.split(',').map((s) => s.trim()).filter(Boolean)
      : [],
    refreshMaxCycleMs: env.PRICE_REFRESH_MAX_CYCLE_MS,
    circuitBreaker: {
      failureThreshold: env.CIRCUIT_BREAKER_FAILURE_THRESHOLD,
      successThreshold: env.CIRCUIT_BREAKER_SUCCESS_THRESHOLD,
      timeoutMs: env.CIRCUIT_BREAKER_TIMEOUT_MS,
    },
  },
  priceSources: {
    // How long a source's circuit stays open after a nonRetryable (e.g. 401)
    // failure before it's attempted again.
    circuitCooldownMs: env.PRICE_SOURCE_CIRCUIT_COOLDOWN_MS,
    // Minimum gap between repeated "circuit open, skipping" log lines while
    // the circuit stays open, so a misconfigured key doesn't spam one log
    // line per fetch cycle for the entire cooldown window.
    circuitReminderIntervalMs: env.PRICE_SOURCE_CIRCUIT_REMINDER_MS,
  },
  airdrops: {
    // How often the expiry reconciliation job scans non-terminal airdrops
    // against the live Horizon ledger sequence.
    expiryCheckIntervalSeconds: env.AIRDROP_EXPIRY_CHECK_INTERVAL_SECONDS,
    // getCurrentLedger() is a live Horizon call with no caching; a job that
    // polls frequently should reuse the same ledger sequence for this long
    // rather than hitting Horizon once per airdrop per cycle.
    ledgerCacheTtlMs: env.AIRDROP_LEDGER_CACHE_TTL_MS,
    // SSCAN batch size used when scanning the full airdrop ID set — keeps
    // each Redis round-trip small instead of loading the whole set (SMEMBERS)
    // into memory at once.
    expiryScanBatchSize: env.AIRDROP_EXPIRY_SCAN_BATCH_SIZE,
    csvMaxBytes: env.AIRDROP_CSV_MAX_BYTES,
    jsonMaxBytes: env.AIRDROP_JSON_MAX_BYTES,
    maxRecipients: 10000,
    rateLimit: {
      windowSeconds: env.AIRDROP_RATELIMIT_WINDOW,
      max: env.AIRDROP_RATELIMIT_MAX,
    },
  },
  watchedAssets: parsedWatchedAssets,
  leaderElection: {
    instanceId: env.INSTANCE_ID || `${require('os').hostname()}-${require('crypto').randomUUID().slice(0, 8)}`,
    leaseTtlMs: env.LEASE_TTL_MS,
    renewIntervalMs: env.LEASE_RENEW_INTERVAL_MS,
  },
  auth: {
    adminApiKey: env.ADMIN_API_KEY,
    bcryptRounds: env.BCRYPT_ROUNDS,
    apiKeyRotationGraceSeconds: env.API_KEY_ROTATION_GRACE_SECONDS,
  },
  apiKeyRateLimit: {
    windowSeconds: env.API_KEY_RATELIMIT_WINDOW_SECONDS,
    // `free` is the tier assigned to any key created without an explicit
    // tier, so existing keys keep working after this change.
    defaultTier: 'free',
    tiers: {
      free: env.API_KEY_RATELIMIT_FREE_MAX,
      pro: env.API_KEY_RATELIMIT_PRO_MAX,
      admin: env.API_KEY_RATELIMIT_ADMIN_MAX,
    },
  },
  sentryDsn: env.SENTRY_DSN,
  slowRequestThresholdMs: env.SLOW_REQUEST_THRESHOLD_MS,
  routeTimeoutMs: env.ROUTE_TIMEOUT_MS,
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY, env.NODE_ENV),
  https: {
    enforce: process.env.ENFORCE_HTTPS !== undefined && process.env.ENFORCE_HTTPS !== ''
      ? process.env.ENFORCE_HTTPS === 'true'
      : env.NODE_ENV === 'production',
    host: process.env.HTTPS_HOST || process.env.PUBLIC_HOSTNAME || '',
    allowedHosts: (process.env.ALLOWED_HOSTS || '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean),
    hstsMaxAge: parseInt(process.env.HSTS_MAX_AGE_SECONDS, 10) || 31536000,
    hstsIncludeSubDomains: process.env.HSTS_INCLUDE_SUBDOMAINS !== 'false',
    // Preload is strictly opt-in because removal from browser preload lists takes months.
    hstsPreload: process.env.HSTS_PRELOAD === 'true',
  },
  webhookSecretEncryptionKey: env.WEBHOOK_SECRET_ENCRYPTION_KEY,
  databaseEncryptionKey: env.DB_ENCRYPTION_KEY,
  dbEncryptionKey: env.DB_ENCRYPTION_KEY,
  // How long browsers may cache a CORS preflight response (issue #344).
  // Exposed as Access-Control-Max-Age on every successful OPTIONS preflight.
  corsMaxAgeSeconds: env.CORS_MAX_AGE_SECONDS,
  corsAllowedOrigins: (process.env.CORS_ALLOWED_ORIGINS || 'http://localhost:3000,http://localhost:3001')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  rateLimit: {
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 60000,
    max: parseInt(process.env.RATE_LIMIT_MAX, 10) || 100,
  },
  priceRateLimit: {
    windowSeconds: parseInt(process.env.PRICE_RATELIMIT_WINDOW, 10) || 60,
    max: parseInt(process.env.PRICE_RATELIMIT_MAX, 10) || 30,
  },
  webhooks: {
    // Global defaults; per-webhook overrides can be set via the
    // WEBHOOK_RETRY_BASE_MS, WEBHOOK_RETRY_FACTOR, WEBHOOK_MAX_ATTEMPTS
    // env vars (#487).
    retryBaseMs: parseInt(process.env.WEBHOOK_RETRY_BASE_MS, 10) || 30000,
    retryFactor: parseFloat(process.env.WEBHOOK_RETRY_FACTOR) || 2,
    timeoutMs: parseInt(process.env.WEBHOOK_TIMEOUT_MS, 10) || 5000,
    // retryPollMs/retryBatchSize: #128 considered retuning these once
    // backoffMs() gained jitter (a wider spread of nextRetryAt values could
    // argue for a shorter poll interval and/or smaller batch, since due
    // items are less likely to arrive in one dense cluster). Left
    // unchanged here — jitter already substantially reduces the size of
    // any one burst on its own, and retuning the poll/batch knobs is a
    // separate operational tradeoff (worker load vs. retry latency) worth
    // its own measurement rather than a guess made alongside this fix.
    retryPollMs: parseBoundedPositiveInt(process.env.WEBHOOK_RETRY_POLL_MS, 5000, 100, 600000),
    // #860 — operators need knobs for the retry worker's fan-out. The batch
    // size bounds how many due retries a single tick pulls from the queue,
    // and max attempts bounds how long a failing delivery is retried before
    // it lands in the dead-letter queue.
    retryBatchSize: parseBoundedPositiveInt(process.env.WEBHOOK_RETRY_BATCH, 25, 1, 500),
    maxAttempts: parseBoundedPositiveInt(process.env.WEBHOOK_MAX_ATTEMPTS, 3, 1, 50),
    jsonMaxBytes: parseInt(process.env.WEBHOOK_JSON_MAX_BYTES, 10) || 65536,
    maxPerSubscriber: parseInt(process.env.WEBHOOK_MAX_PER_SUBSCRIBER, 10) || 100,
    rateLimit: {
      windowSeconds: parseInt(process.env.WEBHOOK_RATELIMIT_WINDOW, 10) || 60,
      max: parseInt(process.env.WEBHOOK_RATELIMIT_MAX, 10) || 60,
    },
    testRateLimit: {
      windowSeconds: parseInt(process.env.WEBHOOK_TEST_RATELIMIT_WINDOW, 10) || 60,
      max: parseInt(process.env.WEBHOOK_TEST_RATELIMIT_MAX, 10) || 5,
    },
    orderedDelivery: process.env.WEBHOOK_ORDERED_DELIVERY === 'true',
    shutdownDrainMs: parseInt(process.env.WEBHOOK_RETRY_SHUTDOWN_DRAIN_MS, 10) || 2000,
    leaseMs: parseInt(process.env.WEBHOOK_RETRY_LEASE_MS, 10) || 300000,
    recoverBatch: parseInt(process.env.WEBHOOK_RETRY_RECOVER_BATCH, 10) || 100,
    dlqMax: parseInt(process.env.WEBHOOK_DLQ_MAX, 10) || 10000,
    deliveryTtlSeconds: parseInt(process.env.WEBHOOK_DELIVERY_TTL_SECONDS, 10) || 2592000,
  },
  ws: {
    maxConnections: parseInt(process.env.WS_MAX_CONNECTIONS, 10) || 100,
    maxConnectionsPerIp: parseInt(process.env.WS_MAX_CONNECTIONS_PER_IP, 10) || 5,
  },
  cacheWarm: {
    enabled: (process.env.CACHE_WARM_ENABLED || 'true').toLowerCase() !== 'false',
    timeoutMs: parseInt(process.env.CACHE_WARM_TIMEOUT_MS, 10) || 30000,
    entryTimeoutMs: parseInt(process.env.CACHE_WARM_ENTRY_TIMEOUT_MS, 10) || 10000,
    maxEntries: parseInt(process.env.CACHE_WARM_MAX_ENTRIES, 10) || 500,
    concurrency: parseInt(process.env.CACHE_WARM_CONCURRENCY, 10) || 8,
    jitterMs: parseInt(process.env.CACHE_WARM_JITTER_MS, 10) || 0,
    lockTtlMs: parseInt(process.env.CACHE_WARM_LOCK_TTL_MS, 10) || 60000,
  },
  trustProxy: (process.env.TRUST_PROXY || 'false').toLowerCase() === 'true',
  cookies: {
    secure: (process.env.COOKIE_SECURE || 'auto').toLowerCase(),
    sameSite: (process.env.COOKIE_SAME_SITE || 'Strict'),
    path: (process.env.COOKIE_PATH || '/'),
    domain: process.env.COOKIE_DOMAIN || undefined,
  },
};


// #291 — Runtime config hot-reload support. When the server receives a
// SIGHUP signal (or watches for .env file changes in development), it
// re-reads environment variables and re-validates them via envalid, then
// replaces the exported config values in-place so all consumers see the
// updated config without a restart.
function reload() {
  require('dotenv').config({ override: true });
  const reloaded = cleanEnv({ ...process.env }, {
    NODE_ENV: str({ default: 'development', choices: ['development', 'test', 'production'] }),
    PORT: port({ default: 3000 }),
    REDIS_URL: url({ devDefault: 'redis://localhost:6379' }),
    DATABASE_URL: url({ devDefault: databaseDevDefault }),
    DATABASE_URL_ENCRYPTED: str({ default: '' }),
    STELLAR_HORIZON_URL: url({ default: 'https://horizon.stellar.org' }),
    SOROBAN_RPC_URL: url({ default: 'https://soroban-rpc.mainnet.stellar.gateway.fm' }),
    USDC_ISSUER: stellarAddress({ default: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335AX2OBFLDTQLNUEHRGPTM6RIA' }),
    COINGECKO_API_KEY: str({ default: '' }),
    COINMARKETCAP_API_KEY: str({ default: '' }),
    INSTANCE_ID: str({ default: '' }),
    LEASE_TTL_MS: positiveInteger({ default: 15000 }),
    LEASE_RENEW_INTERVAL_MS: positiveInteger({ default: 5000 }),
    ADMIN_API_KEY: str({ default: '' }),
    WEBHOOK_SECRET_ENCRYPTION_KEY: str({ devDefault: '' }),
    DB_ENCRYPTION_KEY: str({ default: '' }),
    AIRDROP_CSV_MAX_BYTES: positiveInteger({ default: 5 * 1024 * 1024 }),
    AIRDROP_JSON_MAX_BYTES: positiveInteger({ default: 2 * 1024 * 1024 }),
    AIRDROP_RATELIMIT_WINDOW: positiveInteger({ default: 60 }),
    AIRDROP_RATELIMIT_MAX: positiveInteger({ default: 10 }),
    CORS_MAX_AGE_SECONDS: positiveInteger({ default: 86400 }),
    STATIC_ASSETS_DIR: str({ default: 'public' }),
    STATIC_CDN_URL: optionalHttpUrl({ default: '' }),
    STATIC_ASSETS_MAX_AGE_SECONDS: positiveInteger({ default: 31536000 }),
    PRICE_CACHE_TTL_SECONDS: num({ default: 60 }),
    PRICE_REFRESH_INTERVAL_SECONDS: num({ default: 30 }),
    PRICE_STALE_THRESHOLD_MINUTES: num({ default: 5 }),
    PRICE_ANOMALY_THRESHOLD_PCT: num({ default: 20 }),
    PRICE_MIN_SOURCES: num({ default: 2 }),
    PRICE_ANOMALY_ACTION: str({ default: 'warn', choices: ['warn', 'reject'] }),
    PRICE_SOURCE_PRIORITY: str({ default: '' }),
    PRICE_REFRESH_MAX_CYCLE_MS: num({ default: 90000 }),
    CIRCUIT_BREAKER_FAILURE_THRESHOLD: num({ default: 3 }),
    CIRCUIT_BREAKER_SUCCESS_THRESHOLD: num({ default: 1 }),
    CIRCUIT_BREAKER_TIMEOUT_MS: num({ default: 30000 }),
    PRICE_SOURCE_CIRCUIT_COOLDOWN_MS: num({ default: 15 * 60 * 1000 }),
    PRICE_SOURCE_CIRCUIT_REMINDER_MS: num({ default: 5 * 60 * 1000 }),
    AIRDROP_EXPIRY_CHECK_INTERVAL_SECONDS: num({ default: 60 }),
    AIRDROP_LEDGER_CACHE_TTL_MS: num({ default: 5000 }),
    AIRDROP_EXPIRY_SCAN_BATCH_SIZE: num({ default: 100 }),
    WATCHED_ASSETS: watchedAssets({ default: '' }),
    SENTRY_DSN: str({ default: '' }),
    LOG_LEVEL: str({ default: 'info', choices: ['debug', 'info', 'warn', 'error'] }),
    SLOW_REQUEST_THRESHOLD_MS: num({ default: 1000 }),
    ROUTE_TIMEOUT_MS: num({ default: 30000 }),
    API_KEY_RATELIMIT_WINDOW_SECONDS: positiveInteger({ default: 60 }),
  API_KEY_RATELIMIT_FREE_MAX: positiveInteger({ default: 100 }),
  API_KEY_RATELIMIT_PRO_MAX: positiveInteger({ default: 1000 }),
  API_KEY_RATELIMIT_ADMIN_MAX: positiveInteger({ default: 10000 }),
  BCRYPT_ROUNDS: positiveInteger({ default: 12 }),
  CACHE_WARM_ENABLED: str({ default: 'true' }),
  CACHE_WARM_TIMEOUT_MS: num({ default: 30000 }),
  CACHE_WARM_ENTRY_TIMEOUT_MS: num({ default: 10000 }),
  CACHE_WARM_MAX_ENTRIES: num({ default: 500 }),
  CACHE_WARM_CONCURRENCY: num({ default: 8 }),
  CACHE_WARM_JITTER_MS: num({ default: 0 }),
  CACHE_WARM_LOCK_TTL_MS: num({ default: 60000 }),
});


  const reloadedUsdcIssuer = reloaded.USDC_ISSUER;
  const reloadedWatchedAssets = Array.isArray(reloaded.WATCHED_ASSETS)
    ? reloaded.WATCHED_ASSETS
    : parseWatchedAssets(reloaded.WATCHED_ASSETS);

  // Update all config properties in-place so existing references see new values.
  Object.assign(config, {
    nodeEnv: reloaded.NODE_ENV,
    port: reloaded.PORT,
    debug: process.env.DEBUG !== undefined
      ? process.env.DEBUG === 'true'
      : envDefaults[reloaded.NODE_ENV]?.debug ?? envDefaults.development.debug,
    apiDocs: {
      enabled: process.env.API_DOCS_ENABLED !== undefined
        ? process.env.API_DOCS_ENABLED !== 'false'
        : envDefaults[reloaded.NODE_ENV]?.apiDocsEnabled ?? envDefaults.development.apiDocsEnabled,
    },
    staticAssets: {
      directory: path.resolve(reloaded.STATIC_ASSETS_DIR),
      cdnBaseUrl: reloaded.STATIC_CDN_URL,
      maxAgeSeconds: reloaded.STATIC_ASSETS_MAX_AGE_SECONDS,
    },
    databaseUrl: reloaded.DATABASE_URL,
    databaseUrlEncrypted: reloaded.DATABASE_URL_ENCRYPTED,
    redis: { url: reloaded.REDIS_URL },
    stellar: {
      horizonUrl: reloaded.STELLAR_HORIZON_URL,
      sorobanRpcUrl: reloaded.SOROBAN_RPC_URL,
      usdcIssuer: reloadedUsdcIssuer,
    },
    auth: {
      adminApiKey: reloaded.ADMIN_API_KEY,
      bcryptRounds: reloaded.BCRYPT_ROUNDS,
      apiKeyRotationGraceSeconds: reloaded.API_KEY_ROTATION_GRACE_SECONDS,
    },
    // Issue #373: reload() already re-validated COINMARKETCAP_API_KEY above
    // (it's in the env schema passed to validateEnv) but never applied it —
    // config.coinmarketcap was silently left out of this Object.assign
    // entirely, so even a caller that re-read config.coinmarketcap.apiKey
    // fresh on every call (see coinmarketcap.js's own fix for #373) would
    // still never see a reloaded key change without this.
    coinmarketcap: { ...config.coinmarketcap, apiKey: reloaded.COINMARKETCAP_API_KEY },
    sentryDsn: reloaded.SENTRY_DSN,
    slowRequestThresholdMs: reloaded.SLOW_REQUEST_THRESHOLD_MS,
    routeTimeoutMs: reloaded.ROUTE_TIMEOUT_MS,
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY, reloaded.NODE_ENV),
    https: {
      enforce: process.env.ENFORCE_HTTPS !== undefined && process.env.ENFORCE_HTTPS !== ''
        ? process.env.ENFORCE_HTTPS === 'true'
        : reloaded.NODE_ENV === 'production',
      host: process.env.HTTPS_HOST || process.env.PUBLIC_HOSTNAME || '',
      allowedHosts: (process.env.ALLOWED_HOSTS || '')
        .split(',')
        .map((h) => h.trim())
        .filter(Boolean),
      hstsMaxAge: parseInt(process.env.HSTS_MAX_AGE_SECONDS, 10) || 31536000,
      hstsIncludeSubDomains: process.env.HSTS_INCLUDE_SUBDOMAINS !== 'false',
      hstsPreload: process.env.HSTS_PRELOAD === 'true',
    },
    webhookSecretEncryptionKey: reloaded.WEBHOOK_SECRET_ENCRYPTION_KEY,
    databaseEncryptionKey: reloaded.DB_ENCRYPTION_KEY,
    dbEncryptionKey: reloaded.DB_ENCRYPTION_KEY,
    corsMaxAgeSeconds: reloaded.CORS_MAX_AGE_SECONDS,
    watchedAssets: reloadedWatchedAssets,
    webhooks: {
    ...config.webhooks,
    maxAttempts: parseBoundedPositiveInt(process.env.WEBHOOK_MAX_ATTEMPTS, 3, 1, 50),
    retryPollMs: parseBoundedPositiveInt(process.env.WEBHOOK_RETRY_POLL_MS, 5000, 100, 600000),
    retryBatchSize: parseBoundedPositiveInt(process.env.WEBHOOK_RETRY_BATCH, 25, 1, 500),
    retryBaseMs: parseInt(process.env.WEBHOOK_RETRY_BASE_MS, 10) || 30000,
    retryFactor: parseFloat(process.env.WEBHOOK_RETRY_FACTOR) || 2,
    timeoutMs: parseInt(process.env.WEBHOOK_TIMEOUT_MS, 10) || 5000,
  },
  cacheWarm: {
    ...config.cacheWarm,
    enabled: (process.env.CACHE_WARM_ENABLED || 'true').toLowerCase() !== 'false',
    timeoutMs: parseInt(process.env.CACHE_WARM_TIMEOUT_MS, 10) || 30000,
    entryTimeoutMs: parseInt(process.env.CACHE_WARM_ENTRY_TIMEOUT_MS, 10) || 10000,
    maxEntries: parseInt(process.env.CACHE_WARM_MAX_ENTRIES, 10) || 500,
    concurrency: parseInt(process.env.CACHE_WARM_CONCURRENCY, 10) || 8,
    jitterMs: parseInt(process.env.CACHE_WARM_JITTER_MS, 10) || 0,
    lockTtlMs: parseInt(process.env.CACHE_WARM_LOCK_TTL_MS, 10) || 60000,
  },
  trustProxy: (process.env.TRUST_PROXY || 'false').toLowerCase() === 'true',
  cookies: {
    secure: (process.env.COOKIE_SECURE || 'auto').toLowerCase(),
    sameSite: (process.env.COOKIE_SAME_SITE || 'Strict'),
    path: (process.env.COOKIE_PATH || '/'),
    domain: process.env.COOKIE_DOMAIN || undefined,
  },
  LOG_LEVEL: reloaded.LOG_LEVEL,
});


  return config;
}

// Register SIGHUP handler for production hot-reload
if (process.env.NODE_ENV === 'production') {
  process.on('SIGHUP', () => {
    try {
      reload();
      console.log('[config] Configuration reloaded via SIGHUP');
    } catch (err) {
      console.error('[config] Failed to reload configuration:', err.message);
    }
  });
}

module.exports.reload = reload;