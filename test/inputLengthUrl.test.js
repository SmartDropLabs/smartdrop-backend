'use strict';

const { inputLengthValidation, DEFAULT_MAX_URL_LENGTH } = require('../src/middleware/inputLength');

function mockReqRes(url) {
  const req = { originalUrl: url, body: {}, query: {}, params: {} };
  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json: jest.fn(),
  };
  return { req, res };
}

describe('inputLengthValidation (#835 cap URL/query length)', () => {
  test('rejects a request whose raw URL exceeds the max URL length', () => {
    const middleware = inputLengthValidation();
    const longUrl = `/airdrops?x=${'a'.repeat(DEFAULT_MAX_URL_LENGTH)}`;
    const { req, res } = mockReqRes(longUrl);
    const next = jest.fn();

    middleware(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.arrayContaining([expect.stringContaining('url exceeds maximum length')]),
      }),
    );
  });

  test('allows a request whose raw URL is within the max URL length', () => {
    const middleware = inputLengthValidation();
    const { req, res } = mockReqRes('/airdrops?x=1');
    const next = jest.fn();

    middleware(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });

  test('honours a custom maxUrlLength option', () => {
    const middleware = inputLengthValidation({ maxUrlLength: 10 });
    const { req, res } = mockReqRes('/airdrops?x=1234567890');
    const next = jest.fn();

    middleware(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
  });
});
