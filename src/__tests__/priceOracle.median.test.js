'use strict';

jest.mock('../services/cache', () => ({}));
jest.mock('../logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { median } = require('../services/priceOracle');

// #800
describe('priceOracle median', () => {
  it('throws a typed PRICE_UNAVAILABLE error for an empty source list', () => {
    expect.assertions(2);
    try {
      median([]);
    } catch (err) {
      expect(err.code).toBe('PRICE_UNAVAILABLE');
      expect(err.statusCode).toBe(503);
    }
  });

  it('still computes the median of non-empty lists', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });
});
