'use strict';

const AppError = require('../errors/AppError');
const config = require('../config');

/**
 * Creates per-route timeout middleware.
 * If the response does not finish within `timeoutMs`, it yields a 504 TIMEOUT error.
 */
function routeTimeout(timeoutMs = config.routeTimeoutMs || 30000) {
  return (req, res, next) => {
    const controller = new AbortController();
    // Downstream services can pass this signal to fetch/axios.  Aborting the
    // request is important because timing out Express alone leaves sockets and
    // upstream work running in the background.
    req.signal = controller.signal;
    req.abortController = controller;
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      res.removeListener('finish', cleanup);
      res.removeListener('close', onClose);
    };
    const onClose = () => {
      if (!res.writableEnded) controller.abort(new Error('Request closed'));
      cleanup();
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      controller.abort(new Error('Request timed out'));
      if (!res.headersSent) {
        return next(new AppError('TIMEOUT', 'Route execution timed out', 504, { timeout_ms: timeoutMs }));
      }
      // #825: headers already went out (e.g. a streaming response), so we
      // can no longer send a typed error body — but the handler is still
      // past budget. Destroy the socket instead of leaving the connection
      // open indefinitely.
      if (!res.writableEnded) {
        res.destroy();
      }
    }, timeoutMs);

    res.on('finish', cleanup);
    res.on('close', onClose);

    next();
  };
}

module.exports = { routeTimeout };
