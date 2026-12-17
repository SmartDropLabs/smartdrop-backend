"use strict";

/**
 * API usage analytics (#537).
 *
 * Tracks per-route request counts, status-code distribution, and response
 * times entirely in-process. Designed to be read by the /metrics endpoint or
 * an external scraper. No external dependency required.
 *
 * Usage:
 *   const { analyticsMiddleware, getSnapshot, resetCounters } = require('./apiAnalytics');
 *   app.use(analyticsMiddleware());
 *   // GET /metrics → getSnapshot()
 */

/** @type {Map<string, RouteStats>} key = "METHOD /path" */
const stats = new Map();

/**
 * Upper bound on tracked route keys. Unbounded route labels can explode
 * metric cardinality (#874); once this many distinct normalized routes are
 * tracked, further unseen routes are ignored rather than admitted.
 */
const MAX_TRACKED_ROUTES = 1000;

/**
 * @typedef {Object} RouteStats
 * @property {number} requests   Total request count.
 * @property {number} totalMs    Cumulative response time (ms).
 * @property {Map<number, number>} statusCodes  Count per HTTP status code.
 */

/**
 * Collapse a raw request path into a stable route template (#874).
 *
 * Query strings and fragments are dropped and path segments that look like
 * identifiers (numeric ids, long hex hashes, long mixed tokens) become
 * ":id", so /users/123 and /users/456 aggregate under /users/:id instead of
 * minting a new label per request.
 */
function normalizeRoutePath(path) {
  let p = String(path || "/")
    .split("?")[0]
    .split("#")[0];
  if (!p.startsWith("/")) p = "/" + p;
  const segments = p.split("/").map((segment) => {
    if (segment === "") return segment;
    if (/^\d+$/.test(segment)) return ":id";
    if (/^[0-9a-f]{8,}$/i.test(segment)) return ":id";
    if (segment.length >= 12 && /^[0-9a-zA-Z_-]+$/.test(segment)) return ":id";
    return segment;
  });
  return segments.join("/");
}

function routeKey(method, path) {
  return `${method.toUpperCase()} ${normalizeRoutePath(path)}`;
}

function getOrCreate(key) {
  if (!stats.has(key)) {
    if (stats.size >= MAX_TRACKED_ROUTES) return null;
    stats.set(key, { requests: 0, totalMs: 0, statusCodes: new Map() });
  }
  return stats.get(key);
}

/**
 * Express middleware that records request counts, status codes, and latency
 * for every route. Uses the matched Express route template when available
 * (issue #537) and otherwise normalizes the raw path so path parameters
 * cannot inflate label cardinality (#874). Unmatched routes are still
 * tracked, and the tracked-route cap keeps memory bounded.
 */
function analyticsMiddleware() {
  return function trackApiUsage(req, res, next) {
    const startMs = Date.now();

    res.on("finish", () => {
      const elapsedMs = Date.now() - startMs;

      let routePath = req.path || req.url || "/";
      if (req.route && req.route.path) {
        const pattern = Array.isArray(req.route.path)
          ? req.route.path[0]
          : req.route.path;
        const base = req.baseUrl || "";
        routePath =
          `${base}/${String(pattern).replace(/^\/+/, "")}`.replace(
            /\/+$/,
            "",
          ) || "/";
      }

      const key = routeKey(req.method, routePath);
      const entry = getOrCreate(key);
      if (!entry) return;

      entry.requests += 1;
      entry.totalMs += elapsedMs;
      const code = res.statusCode;
      entry.statusCodes.set(code, (entry.statusCodes.get(code) || 0) + 1);
    });

    next();
  };
}

/**
 * Returns a plain-object snapshot of all collected analytics data.
 * Safe to serialise with JSON.stringify.
 *
 * @returns {{ routes: Array<RouteSnapshot> }}
 */
function getSnapshot() {
  const routes = [];
  for (const [key, entry] of stats.entries()) {
    const [method, ...pathParts] = key.split(" ");
    const path = pathParts.join(" ");
    const avgMs = entry.requests > 0 ? entry.totalMs / entry.requests : 0;
    const statusCodes = {};
    for (const [code, count] of entry.statusCodes.entries()) {
      statusCodes[code] = count;
    }
    routes.push({
      method,
      path,
      requests: entry.requests,
      avgResponseMs: Math.round(avgMs * 100) / 100,
      statusCodes,
    });
  }
  routes.sort((a, b) => b.requests - a.requests);
  return { routes };
}

/**
 * Reset all counters. Primarily useful in tests.
 */
function resetCounters() {
  stats.clear();
}

module.exports = {
  analyticsMiddleware,
  getSnapshot,
  resetCounters,
  normalizeRoutePath,
};
