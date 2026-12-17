const http = require('http');
const https = require('https');
const axios = require('axios');
const config = require('../../config');
const logger = require('../../logger');
const { createCircuitBreaker } = require('./circuitBreaker');
const { getRequestIdHeaders } = require('../../middleware/requestId');

function retryAfterMs(value) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : null;
}

const keepAliveAgents = {
  http: new http.Agent({ keepAlive: true }),
  https: new https.Agent({ keepAlive: true }),
};

const STELLAR_COINGECKO_MAP = {
  XLM: 'stellar',
};

const circuit = createCircuitBreaker({
  sourceName: 'coingecko',
  cooldownMs: config.priceSources.circuitCooldownMs,
  reminderIntervalMs: config.priceSources.circuitReminderIntervalMs,
});

let apiClient = null;
let lastApiKey = undefined;

function getClient() {
  const currentKey = config.coingecko.apiKey;
  if (apiClient && currentKey === lastApiKey) {
    return apiClient;
  }
  const headers = { Accept: 'application/json' };
  if (currentKey) {
    headers['x-cg-demo-api-key'] = currentKey;
  }
  apiClient = axios.create({
    baseURL: config.coingecko.baseUrl,
    headers,
    timeout: 10000,
    httpAgent: keepAliveAgents.http,
    httpsAgent: keepAliveAgents.https,
  });
  lastApiKey = currentKey;
  return apiClient;
}

/**
 * Whether this source can serve the given asset at all — distinct from a
 * transient fetch failure. Callers (priceOracle's fetchFromAllSources)
 * check this before ever invoking the circuit-breaker-wrapped fetchPrice,
 * so a permanently-unsupported asset never counts toward this source's
 * failure threshold (#130).
 */
function isSupported(assetCode) {
  return Boolean(STELLAR_COINGECKO_MAP[assetCode]);
}

async function fetchPrice(assetCode) {
  const coinId = STELLAR_COINGECKO_MAP[assetCode];
  if (!coinId) {
    logger.debug('Asset not supported by CoinGecko', { assetCode });
    return null;
  }

  if (circuit.isOpen()) {
    circuit.noteSkipped({ assetCode });
    return null;
  }

  try {
    const client = getClient();
    const response = await client.get('/simple/price', {
      headers: getRequestIdHeaders(),
      params: {
        ids: coinId,
        vs_currencies: 'usd',
      },
    });

    // A successful HTTP round-trip means any configured API key is valid,
    // regardless of whether this particular coin had usable price data.
    circuit.close();

    const price = response.data[coinId]?.usd;
    if (price === undefined || price === null) {
      return null;
    }

    return price;
  } catch (err) {
    if (err.response?.status === 401) {
      // Per CoinGecko's docs, 401 means a missing/invalid API key — a
      // permanent misconfiguration, not something that self-heals on
      // retry. Distinct from 403 (CDN/firewall block) and 429 (rate
      // limit), neither of which indicate a bad key.
      // #370 — use a 10x longer cooldown for auth failures vs transient
      // errors: a bad API key won't self-heal, so hammering the endpoint
      // wastes quota and triggers rate limits.
      err.nonRetryable = true;
      circuit.open({ assetCode, cooldownMs: config.priceSources.circuitCooldownMs * 10 });
      logger.warn('CoinGecko authentication failed', { assetCode });
      throw err;
    }
    if (err.response?.status === 429) {
      const retryMs = retryAfterMs(err.response.headers?.['retry-after']);
      if (retryMs !== null) circuit.open({ assetCode, cooldownMs: retryMs });
      logger.warn('CoinGecko rate limit hit', { assetCode });
    } else {
      logger.warn('CoinGecko price fetch failed', { assetCode, error: err.message });
    }
    return null;
  }
}

module.exports = { fetchPrice, isSupported, getCircuitState: circuit.getState };
