const express = require('express');
const config = require('../config');
const { requireApiKey } = require('../middleware/auth');
const { routeTimeout } = require('../middleware/timeout');
const { validate } = require('../middleware/validate');
const buildRateLimit = require('../middleware/rateLimit');
const priceOracle = require('../services/priceOracle');
const alertsService = require('../services/alerts');
const AppError = require('../errors/AppError');
const { priceParamsSchema, priceQuerySchema } = require('../validation/schemas');
const { assertValidPriceData } = require('../validation/priceData');

const router = express.Router();

// #819 — short max-age (with a brief stale window) so clients and CDNs absorb
// bursts without every request reaching the oracle at the same instant.
const PRICE_CACHE_CONTROL = 'public, max-age=5, stale-while-revalidate=10';

const validatePriceParams = validate(priceParamsSchema, 'params');
const validatePriceQuery = validate(priceQuerySchema, 'query');
const priceLimit = buildRateLimit({
  windowSeconds: config.priceRateLimit.windowSeconds,
  max: config.priceRateLimit.max,
  keyPrefix: 'prices',
});

router.use(priceLimit);

function validateAssetCode(assetCode) {
  if (!assetCode || typeof assetCode !== 'string') return false;
  if (assetCode.length < 1 || assetCode.length > 12) return false;
  return /^[A-Z0-9]+$/.test(assetCode);
}

router.get('/prices/:asset_code', validatePriceParams, validatePriceQuery, async (req, res, next) => {
  try {
    const { asset_code: normalizedCode } = req.validated.params;
    const { issuer } = req.validated.query;

    const priceData = assertValidPriceData(await priceOracle.getPrice(normalizedCode, issuer || null));

    if (priceData.price_usd === null) {
      throw new AppError('NOT_FOUND', `No price data found for ${normalizedCode}`, 404, { asset_code: normalizedCode, issuer: issuer || null });
    }

    await alertsService.evaluateForAsset(normalizedCode, priceData.price_usd);
    res.set('Cache-Control', PRICE_CACHE_CONTROL);
    return res.json(priceData);
  } catch (err) {
    return next(err);
  }
});

router.get('/prices/:asset_code/refresh', routeTimeout(), requireApiKey(), validatePriceParams, validatePriceQuery, async (req, res, next) => {
  try {
    const { asset_code: normalizedCode } = req.validated.params;
    const { issuer } = req.validated.query;

    const priceData = assertValidPriceData(await priceOracle.fetchFreshPrice(normalizedCode, issuer || null));
    if (priceData.price_usd === null) {
      throw new AppError('UPSTREAM_ERROR', 'All price sources failed', 502, { asset_code: normalizedCode, issuer: issuer || null });
    }
    await alertsService.evaluateForAsset(normalizedCode, priceData.price_usd);
    return res.json(priceData);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
