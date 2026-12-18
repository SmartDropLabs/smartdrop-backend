'use strict';

/**
 * Input length validation middleware (#523).
 *
 * Validates that string fields in request body/query/params do not exceed
 * configured maximum lengths. Prevents buffer overflow, database issues,
 * and other security vulnerabilities from oversized inputs.
 */

const DEFAULT_MAX_STRING_LENGTH = 5000;
const DEFAULT_MAX_ARRAY_LENGTH = 100;
// Per-field checks alone don't bound the request: many small fields (or a
// long flat query string) can still add up to an oversized URL (#835).
const DEFAULT_MAX_URL_LENGTH = 8192;

/** Per-field maximum lengths for known fields. */
const FIELD_MAX_LENGTHS = {
  // General fields
  name: 200,
  description: 5000,
  url: 2000,
  email: 320,
  phone: 20,
  message: 5000,
  comment: 5000,
  note: 1000,
  title: 200,
  reason: 500,
  note: 1000,

  // Stellar-specific
  address: 56,
  memo: 28,
  memoText: 28,
  txHash: 64,
  secret: 56,

  // Identifiers
  id: 100,
  slug: 100,
  token: 500,
  apiKey: 100,

  // Content
  bio: 1000,
  content: 10000,
  body: 10000,
};

function getMaxLength(field, defaultValue, fieldLimits = FIELD_MAX_LENGTHS) {
  return fieldLimits[field] ?? defaultValue;
}

function checkStringLengths(
  obj,
  path = '',
  errors = [],
  {
    fieldLimits = FIELD_MAX_LENGTHS,
    maxStringLength = DEFAULT_MAX_STRING_LENGTH,
    maxArrayLength = DEFAULT_MAX_ARRAY_LENGTH,
  } = {},
) {
  if (obj === null || obj === undefined) return errors;

  if (typeof obj === 'string') {
    // Normalize Unicode before length validation to prevent validation bypass (#656)
    const normalized = obj.normalize('NFC');
    const field = path.split('.').pop();
    const max = getMaxLength(field, maxStringLength, fieldLimits);
    if (normalized.length > max) {
      errors.push(`${path || 'value'} exceeds maximum length of ${max} (got ${normalized.length})`);
    }
    return errors;
  }

  if (Array.isArray(obj)) {
    if (obj.length > maxArrayLength) {
      errors.push(`${path || 'array'} exceeds maximum length of ${maxArrayLength} (got ${obj.length})`);
    }
    obj.forEach((item, index) =>
      checkStringLengths(item, `${path}[${index}]`, errors, { fieldLimits, maxStringLength, maxArrayLength }),
    );
    return errors;
  }

  if (typeof obj === 'object') {
    for (const [key, value] of Object.entries(obj)) {
      checkStringLengths(value, path ? `${path}.${key}` : key, errors, {
        fieldLimits,
        maxStringLength,
        maxArrayLength,
      });
    }
  }

  return errors;
}

/**
 * Express middleware that validates input lengths.
 * Rejects requests with 400 if any field exceeds its maximum length.
 */
function inputLengthValidation(options = {}) {
  const {
    maxStringLength = DEFAULT_MAX_STRING_LENGTH,
    maxArrayLength = DEFAULT_MAX_ARRAY_LENGTH,
    maxUrlLength = DEFAULT_MAX_URL_LENGTH,
    fields = {},
  } = options;

  // Merge custom field limits with defaults
  const maxLimits = { ...FIELD_MAX_LENGTHS, ...fields };
  const checkOpts = { fieldLimits: maxLimits, maxStringLength, maxArrayLength };

  return (req, res, next) => {
    const errors = [];

    // Validate the raw URL/query string length so a flood of small fields
    // can't add up to an oversized request even though each one individually
    // passes its per-field limit (#835).
    const url = req.originalUrl || req.url || '';
    if (url.length > maxUrlLength) {
      errors.push(`url exceeds maximum length of ${maxUrlLength} (got ${url.length})`);
    }

    // Validate body
    if (req.body && typeof req.body === 'object') {
      checkStringLengths(req.body, 'body', errors, checkOpts);
    }

    // Validate query params
    if (req.query && typeof req.query === 'object') {
      checkStringLengths(req.query, 'query', errors, checkOpts);
    }

    // Validate route params
    if (req.params && typeof req.params === 'object') {
      checkStringLengths(req.params, 'params', errors, checkOpts);
    }

    if (errors.length > 0) {
      return res.status(400).json({
        error: 'Input validation failed',
        message: 'One or more fields exceed maximum allowed length.',
        details: errors,
      });
    }

    next();
  };
}

module.exports = {
  inputLengthValidation,
  FIELD_MAX_LENGTHS,
  DEFAULT_MAX_STRING_LENGTH,
  DEFAULT_MAX_ARRAY_LENGTH,
  DEFAULT_MAX_URL_LENGTH,
  checkStringLengths,
};
