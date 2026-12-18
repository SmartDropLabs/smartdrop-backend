'use strict';

const express = require('express');
const request = require('supertest');
const { tracingMiddleware, parseTraceparent } = require('../src/middleware/tracing');
const { requestIdMiddleware, requestContext } = require('../src/middleware/requestId');

function buildApp() {
  const app = express();
  app.use(requestIdMiddleware);
  app.use(tracingMiddleware);
  app.get('/ping', (req, res) => {
    res.json({ traceId: req.traceId, storeTraceId: requestContext.getStore()?.traceId });
  });
  return app;
}

describe('Issue #843: W3C traceparent propagation', () => {
  test('generates a new trace context and returns it on response headers', async () => {
    const res = await request(buildApp()).get('/ping');

    expect(res.status).toBe(200);
    expect(res.headers.traceparent).toBeDefined();
    expect(res.headers['x-trace-id']).toBeDefined();
    expect(res.body.traceId).toBe(res.headers['x-trace-id']);
  });

  test('propagates an incoming traceparent trace id instead of generating a new one', async () => {
    const incoming = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
    const res = await request(buildApp()).get('/ping').set('traceparent', incoming);

    expect(res.body.traceId).toBe(parseTraceparent(incoming).traceId);
  });

  test('stamps the trace id onto the request-id context for logging', async () => {
    const res = await request(buildApp()).get('/ping');

    expect(res.body.storeTraceId).toBe(res.body.traceId);
  });
});
