'use strict';

const express = require('express');

function stripTrailingSlashes(value) {
  return (value || '').replace(/\/+$/, '');
}

const ONE_YEAR_SECONDS = 31536000;

// Issue #841: build tools (webpack/vite/etc.) fingerprint asset filenames
// with a content hash (e.g. app.3f8a9c2d.js), so a fingerprinted asset can
// be cached forever — a new version always gets a new URL.
const FINGERPRINTED_ASSET_RE = /\.[0-9a-f]{8,32}\.[a-z0-9]+$/i;

function isFingerprintedAsset(filePath) {
  return FINGERPRINTED_ASSET_RE.test(filePath);
}

function createStaticAssetsMiddleware({ directory, cdnBaseUrl, maxAgeSeconds } = {}) {
  const cdnRoot = stripTrailingSlashes(cdnBaseUrl);

  if (cdnRoot) {
    return function cdnAssetRedirect(req, res, next) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();

      let assetPath;
      try {
        assetPath = decodeURIComponent(req.path);
      } catch {
        return next();
      }

      assetPath = stripTrailingSlashes(assetPath).replace(/^\/+/, '');
      if (!assetPath) return next();

      const segments = assetPath.split(/[\\/]+/);
      if (segments.includes('..')) return next();

      const encodedPath = assetPath.split('/').map(encodeURIComponent).join('/');
      const queryIndex = req.originalUrl.indexOf('?');
      const query = queryIndex === -1 ? '' : req.originalUrl.slice(queryIndex);

      return res.redirect(302, `${cdnRoot}/${encodedPath}${query}`);
    };
  }

  return express.static(directory, {
    fallthrough: true,
    immutable: true,
    index: false,
    maxAge: Math.max(0, maxAgeSeconds || 0) * 1000,
    setHeaders(res, filePath) {
      if (isFingerprintedAsset(filePath)) {
        res.setHeader('Cache-Control', `public, max-age=${ONE_YEAR_SECONDS}, immutable`);
      }
    },
  });
}

module.exports = { createStaticAssetsMiddleware, isFingerprintedAsset };
