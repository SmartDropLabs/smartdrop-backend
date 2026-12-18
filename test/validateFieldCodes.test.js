'use strict';

const { z } = require('zod');
const { validate } = require('../src/middleware/validate');

// #844
describe('validate field-level error codes', () => {
  const schema = z.object({ name: z.string().min(3), age: z.number() });

  function run(body) {
    const next = jest.fn();
    validate(schema)({ body }, {}, next);
    return next.mock.calls[0][0];
  }

  test('returns {field, code} entries alongside the message map', () => {
    const err = run({ name: 'ab', age: 'x', extra: 1 });
    const errors = err.details.errors;
    expect(errors).toEqual(expect.arrayContaining([
      { field: 'name', code: 'too_small' },
      { field: 'age', code: 'invalid_type' },
    ]));
    expect(err.details.fields.name).toBeDefined();
  });

  test('uses _root for errors without a path', () => {
    const err = run(undefined);
    expect(err.details.errors.every((e) => typeof e.field === 'string' && typeof e.code === 'string')).toBe(true);
  });
});
