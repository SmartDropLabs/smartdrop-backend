'use strict';

const stampede = require('./stampede');
const cacheService = require('../services/cache');
const { DEFAULT_TTL_SECONDS } = require('./constants');

module.exports = {
  ...stampede,
  cache: cacheService,
  DEFAULT_TTL_SECONDS,
};
