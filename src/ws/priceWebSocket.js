"use strict";

const { WebSocketServer } = require("ws");
const logger = require("../logger");
const apiKeys = require("../services/apiKeys");
const subscriptionManager = require("./PriceSubscriptionManager");

// Issue #870: protocol-level heartbeat. The app-level ping/pong handled by
// PriceSubscriptionManager only proves the peer is running JS; a half-open
// TCP connection never answers a WebSocket control frame, so each socket is
// pinged here and terminated when no pong arrives before the next interval.
const HEARTBEAT_INTERVAL_MS = 30_000;

let wss = null;
let heartbeatTimer = null;

function startSocketHeartbeat() {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    if (!wss || !wss.clients) return;
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        logger.warn("Terminating dead WebSocket socket (missed pong)");
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        // ping() on a closing socket throws; terminate covers it next tick.
        ws.terminate();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  if (heartbeatTimer.unref) heartbeatTimer.unref();
}

function stopSocketHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function extractBearerToken(header) {
  if (!header || typeof header !== "string") return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function getClientIp(req) {
  const xForwardedFor = req.headers["x-forwarded-for"];
  if (xForwardedFor) {
    return xForwardedFor.split(",")[0].trim();
  }
  return req.socket.remoteAddress;
}

async function authenticateUpgrade(info) {
  const token = extractBearerToken(info.req.headers.authorization);
  if (!token) {
    return false;
  }

  try {
    const apiKey = await apiKeys.validateApiKey(token);
    if (!apiKey) {
      return false;
    }
    return true;
  } catch (err) {
    logger.warn("WebSocket authentication failed", { error: err.message });
    return false;
  }
}

/**
 * Attach the WebSocket server to an existing HTTP server.
 * Clients connect at ws://<host>/ws
 */
function attach(httpServer) {
  wss = new WebSocketServer({
    server: httpServer,
    path: "/ws",
    verifyClient: authenticateUpgrade,
  });

  wss.on("connection", (ws, req) => {
    logger.info("Incoming WS connection", { ip: getClientIp(req) });
    ws.isAlive = true;
    ws.on("pong", () => {
      ws.isAlive = true;
    });
    subscriptionManager.add(ws, req);
  });

  wss.on("error", (err) => {
    logger.error("WebSocket server error", { error: err.message });
  });

  // Clean up all WebSocket connections when the HTTP server closes (issue #528).
  // Without this, sockets remain open after the server shuts down, leaking
  // file descriptors and preventing graceful exit.
  httpServer.on("close", () => {
    subscriptionManager.drain(1000).catch(() => {});
  });

  subscriptionManager.startHeartbeat();
  startSocketHeartbeat();
  logger.info("WebSocket price-stream server attached at /ws");

  return wss;
}

/**
 * Health snapshot of the WebSocket server for the /health endpoint.
 * Reports unhealthy (rather than throwing) when the server has not been
 * attached yet, so /health can still answer during early startup.
 */
function getHealth() {
  if (!wss) {
    return {
      healthy: false,
      connections: 0,
      error: "WebSocket server not initialized",
    };
  }
  return {
    healthy: true,
    connections: wss.clients ? wss.clients.size : 0,
    error: null,
  };
}

/**
 * Gracefully close all WebSocket connections and stop the heartbeat.
 * Call this during process shutdown to avoid abrupt connection drops.
 */
async function shutdown(wss, drainTimeoutMs = 5000) {
  if (!wss) return;

  stopSocketHeartbeat();
  await subscriptionManager.drain(drainTimeoutMs);

  await new Promise((resolve) => {
    wss.close(() => {
      logger.info("WebSocket server closed");
      resolve();
    });
  });
}

module.exports = { attach, getHealth, shutdown };
