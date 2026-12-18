const { Asset, Horizon } = require('@stellar/stellar-sdk');
const config = require('../../config');
const logger = require('../../logger');
const { addRequestIdHeaderInterceptor } = require('../../middleware/requestId');

const HORIZON_TIMEOUT_MS = config.priceSources?.horizonTimeoutMs || 10000;

let server = null;
let serverHorizonUrl = null;

function getServer() {
  // Issue #372: config.stellar is replaced wholesale by config.reload()
  // (SIGHUP hot-reload in production) — a cached server built from the
  // horizonUrl that was current at first use would otherwise keep talking
  // to the old Horizon endpoint forever. Rebuild whenever it differs from
  // what's cached, rather than only ever building once.
  if (!server || serverHorizonUrl !== config.stellar.horizonUrl) {
    server = addRequestIdHeaderInterceptor(
      new Horizon.Server(config.stellar.horizonUrl, { timeout: HORIZON_TIMEOUT_MS })
    );
    serverHorizonUrl = config.stellar.horizonUrl;
  }
  return server;
}

function xlmAsset() {
  return Asset.native();
}

function usdcAsset() {
  return new Asset('USDC', config.stellar.usdcIssuer);
}

function issuedAsset(assetCode, issuer) {
  return new Asset(assetCode, issuer);
}

function midpointFromOrderBook(orderBook) {
  if (!orderBook || (!Array.isArray(orderBook.bids) && !Array.isArray(orderBook.asks))) return null;
  const bidPrice = orderBook.bids?.[0]?.price;
  const askPrice = orderBook.asks?.[0]?.price;
  const bestBid = bidPrice !== undefined ? parseFloat(bidPrice) : null;
  const bestAsk = askPrice !== undefined ? parseFloat(askPrice) : null;
  const hasBid = Number.isFinite(bestBid) && bestBid > 0;
  const hasAsk = Number.isFinite(bestAsk) && bestAsk > 0;

  if (hasBid && hasAsk) return (bestBid + bestAsk) / 2;
  if (hasBid) return bestBid;
  if (hasAsk) return bestAsk;
  return null;
}

async function fetchOrderBookMidpoint(horizon, base, counter) {
  const orderBook = await horizon.orderbook(base, counter).limit(1).call();
  return midpointFromOrderBook(orderBook);
}

/**
 * Whether this source can serve the given asset/issuer at all — distinct
 * from a transient fetch failure. Callers (priceOracle's fetchFromAllSources)
 * check this before ever invoking the circuit-breaker-wrapped fetchPrice, so
 * an issued asset queried without an issuer never counts toward this
 * source's failure threshold (#130). Matches fetchPrice's own
 * issuer-required check exactly.
 */
function isSupported(assetCode, issuer = null) {
  const normalizedCode = (assetCode || '').toUpperCase();
  if (normalizedCode === 'XLM') return true;
  return Boolean(issuer);
}

async function fetchPrice(assetCode, issuer) {
  try {
    const horizon = getServer();
    const normalizedCode = assetCode.toUpperCase();

    if (!issuer && normalizedCode !== 'XLM') {
      logger.debug('Stellar DEX issuer required for issued asset', { assetCode });
      return null;
    }

    if (normalizedCode === 'XLM') {
      return await fetchOrderBookMidpoint(horizon, xlmAsset(), usdcAsset());
    }

    const assetInXlmPromise = fetchOrderBookMidpoint(
      horizon,
      issuedAsset(normalizedCode, issuer),
      xlmAsset()
    );
    const xlmUsdPromise = getXlmUsdPrice(horizon);
    const [assetInXlm, xlmUsd] = await Promise.all([assetInXlmPromise, xlmUsdPromise]);
    if (assetInXlm === null) return null;
    if (xlmUsd === null) return null;
    return assetInXlm * xlmUsd;
  } catch (err) {
    logger.warn('Stellar DEX price fetch failed', { assetCode, issuer, error: err.message });
    throw err;
  }
}

async function getXlmUsdPrice(horizon) {
  try {
    return await fetchOrderBookMidpoint(horizon, xlmAsset(), usdcAsset());
  } catch (err) {
    logger.warn('XLM/USDC price fetch failed', { error: err.message });
    throw err;
  }
}

module.exports = { fetchPrice, isSupported };
