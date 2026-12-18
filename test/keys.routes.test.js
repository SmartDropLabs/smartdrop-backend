"use strict";

/**
 * #820 — the full API key secret must only ever be returned once, in the
 * response to the request that created (or rotated) it. Every other read
 * path (list, usage) must expose only the non-secret key_prefix.
 */

const adminApiKey = "a".repeat(64);
process.env.ADMIN_API_KEY = adminApiKey;

const express = require("express");
const request = require("supertest");
const { createCacheMock } = require("./helpers/cacheMock");

const mockHelper = createCacheMock();
const { reset } = mockHelper;

jest.mock("../src/services/cache", () => mockHelper.cacheMock);
jest.mock("../src/logger", () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const keysRouter = require("../src/routes/keys");
const { errorHandler } = require("../src/middleware/errorHandler");

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", keysRouter);
  app.use(errorHandler);
  return app;
}

beforeEach(() => {
  reset();
});

describe("API key secret exposure (#820)", () => {
  const app = buildApp();

  test("POST /keys returns the full secret once, on create", async () => {
    const res = await request(app)
      .post("/api/v1/keys")
      .set("Authorization", `Bearer ${adminApiKey}`)
      .send({ label: "test key", scopes: ["default"] });

    expect(res.status).toBe(201);
    expect(typeof res.body.api_key).toBe("string");
    expect(res.body.api_key.length).toBeGreaterThan(0);
    expect(res.body.key).not.toHaveProperty("api_key");
    expect(res.body.key).not.toHaveProperty("key_hash");
  });

  test("GET /keys never includes the secret, only key_prefix", async () => {
    const created = await request(app)
      .post("/api/v1/keys")
      .set("Authorization", `Bearer ${adminApiKey}`)
      .send({ label: "test key", scopes: ["default"] });
    const { api_key: secret } = created.body;

    const res = await request(app)
      .get("/api/v1/keys")
      .set("Authorization", `Bearer ${adminApiKey}`);

    expect(res.status).toBe(200);
    expect(res.body.keys).toHaveLength(1);
    const listed = res.body.keys[0];
    expect(listed).not.toHaveProperty("api_key");
    expect(listed).not.toHaveProperty("key_hash");
    expect(listed.key_prefix).toBe(secret.slice(0, 8));
    expect(JSON.stringify(res.body)).not.toContain(secret);
  });

  test("POST /keys/:id/rotate returns the new secret once, without leaking the old one", async () => {
    const created = await request(app)
      .post("/api/v1/keys")
      .set("Authorization", `Bearer ${adminApiKey}`)
      .send({ label: "test key", scopes: ["default"] });
    const oldSecret = created.body.api_key;

    const rotated = await request(app)
      .post(`/api/v1/keys/${created.body.key.id}/rotate`)
      .set("Authorization", `Bearer ${adminApiKey}`)
      .send({});

    expect(rotated.status).toBe(201);
    expect(typeof rotated.body.api_key).toBe("string");
    expect(rotated.body.rotated_from).not.toHaveProperty("api_key");
    expect(rotated.body.rotated_from).not.toHaveProperty("key_hash");
    expect(JSON.stringify(rotated.body.rotated_from)).not.toContain(oldSecret);
  });
});
