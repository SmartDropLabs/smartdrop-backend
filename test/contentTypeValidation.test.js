'use strict';

const express = require('express');
const request = require('supertest');
const {
  contentTypeValidationMiddleware,
} = require('../src/middleware/contentTypeValidation');

function buildApp() {
  const app = express();
  app.use(contentTypeValidationMiddleware);
  app.post('/echo', (req, res) => res.status(200).json({ ok: true }));
  return app;
}

describe('contentTypeValidationMiddleware', () => {
  test('accepts application/json with a charset parameter (#826)', async () => {
    const res = await request(buildApp())
      .post('/echo')
      .set('Content-Type', 'application/json; charset=utf-8')
      .send('{}');

    expect(res.status).toBe(200);
  });

  test('accepts mixed-case media type with charset', async () => {
    const res = await request(buildApp())
      .post('/echo')
      .set('Content-Type', 'Application/JSON; charset=UTF-8')
      .send('{}');

    expect(res.status).toBe(200);
  });

  test('rejects an unsupported media type', async () => {
    const res = await request(buildApp())
      .post('/echo')
      .set('Content-Type', 'application/xml')
      .send('<a/>');

    expect(res.status).toBe(415);
  });

  test('rejects a request with no Content-Type header', async () => {
    const res = await request(buildApp())
      .post('/echo')
      .unset('Content-Type')
      .send();

    expect(res.status).toBe(400);
  });
});
