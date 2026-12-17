'use strict';

const winston = require('winston');

/**
 * Log redaction.
 *
 * Winston's JSON formatter already JSON-escapes string values, so the risk
 * here is NOT structurally corrupting log lines. The risks are:
 *   1. Correlation/secret leakage: sensitive values flowing into every log line.
 *   2. Volume: extremely long values (e.g. an oversized X-Request-ID) bloating
 *      every downstream log line.
 *
 * This format redacts two ways:
 *   - Key-based: any object key containing apikey/privatekey/secret/token/
 *     authorization triggers redaction of its value.
 *   - Pattern-based: every string value (regardless of key) is scanned for
 *     webhook secret shapes (`whsec_…`, partially revealed as `whsec_****` for
 *     operator debuggability) and for credentials embedded in URLs
 *     (`?token=…`, `?secret=…`, `?key=…`), which are replaced in place.
 *
 * Arrays are walked as first-class nodes: a plain array of secret-shaped
 * strings (not wrapped in an object) is now redacted, not just arrays of
 * objects with sensitive keys.
 */

const SENSITIVE_KEYS = [
  'apikey',
  'privatekey',
  'secret',
  'token',
  'authorization',
  'password',
  'passwd',
  'cookie',
  'cookies',
  'setcookie',
  'body',
  'reqbody',
  'requestbody',
  'credential',
  'credentials',
  'jwt',
  'session',
  'bearer',
];

const ENTIRELY_REDACTED_KEYS = [
  'body',
  'reqbody',
  'requestbody',
  'authorization',
  'cookie',
  'cookies',
  'setcookie',
  'password',
  'passwd',
];

// Matches webhook secrets (whsec_ + hex). Safe to match broadly: the prefix is
// distinctive and only ever precedes a secret in this codebase.
const WHSEC_RE = /whsec_[0-9a-f]+/gi;

// Matches token=/secret=/key=/password= query parameters embedded in any string value,
// capturing the parameter name so we can preserve it and only redact the value.
const QUERY_SECRET_RE = /([?&](?:token|secret|key|api_key|password|auth|sig|signature|access_token|credential|session)=)([^&#\s]+)/gi;

// Matches `Bearer <token>` in free-form strings so bearer tokens never appear
// in logs even when they are not under a sensitive key.
const BEARER_TOKEN_RE = /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi;

// Normalize a key for matching: treat `_`/`-` as nothing so `api_key`,
// `ApiKey`, `PRIVATE_KEY` all match their tokens.
function normKey(key) {
  return String(key).toLowerCase().replace(/[_-]/g, '');
}

function isSensitiveKey(key) {
  const n = normKey(key);
  return SENSITIVE_KEYS.some((k) => n.includes(k));
}

function isEntirelyRedactedKey(key) {
  const n = normKey(key);
  return ENTIRELY_REDACTED_KEYS.some((k) => n === k || n.includes(k));
}

function redactWhsec(value) {
  return value.replace(WHSEC_RE, 'whsec_****');
}

function redactQuerySecrets(value) {
  return value.replace(QUERY_SECRET_RE, '$1[REDACTED]');
}

function redactBearer(value) {
  return value.replace(BEARER_TOKEN_RE, 'Bearer [REDACTED]');
}

// Comprehensive PII detection patterns (#634)
const PII_PATTERNS = [
  // Credit cards (Visa, MasterCard, Amex, Discover, etc. 13-19 digits, separated by hyphens or spaces)
  /\b(?:\d{4}[- ]?){3}\d{4}\b/g,
  /\b\d{4}[- ]?\d{6}[- ]?\d{5}\b/g,
  // Social Security Numbers (SSN: AAA-GG-SSSS)
  /\b\d{3}[- ]\d{2}[- ]\d{4}\b/g,
  // Stellar secret keys (starts with S, 56 characters base32)
  /\bS[A-Z2-7]{55}\b/g,
  // Email addresses
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  // Phone numbers (e.g. +1-555-555-5555, (555) 555-5555, 555-555-5555)
  /\b(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g,
];

// Operator-supplied redaction rules (#698). They run after the built-in PII
// patterns, in the order given. Empty by default, so behaviour is unchanged
// until rules are set.
let customRules = [];
const routeRedactionFields = new Map();

function compileRule(rule) {
  if (!rule || typeof rule !== 'object') {
    throw new Error('redaction rule must be an object');
  }
  const { name, pattern, replacement = '[REDACTED]' } = rule;
  if (typeof name !== 'string' || name === '') {
    throw new Error('redaction rule needs a non-empty name');
  }
  if (!(pattern instanceof RegExp)) {
    throw new Error(`redaction rule "${name}" pattern must be a RegExp`);
  }
  if (typeof replacement !== 'string') {
    throw new Error(`redaction rule "${name}" replacement must be a string`);
  }
  // Always global, so every match is replaced, and copied, so no lastIndex
  // state is shared with the caller's RegExp.
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  return { name, pattern: new RegExp(pattern.source, flags), replacement };
}

/**
 * Replace the custom redaction rules. Pass an empty array to clear them.
 * @param {Array<{name: string, pattern: RegExp, replacement?: string}>} rules
 */
function setCustomRedactionRules(rules) {
  if (!Array.isArray(rules)) {
    throw new Error('setCustomRedactionRules expects an array');
  }
  customRules = rules.map(compileRule);
}

function getCustomRedactionRules() {
  return customRules.map(({ name, pattern, replacement }) => ({ name, pattern, replacement }));
}

/**
 * Register additional fields to redact for a route.
 * Registrations for the same route are combined.
 * @param {string} route
 * @param {string[]} fields
 */
function registerRedactionFields(route, fields) {
  if (typeof route !== 'string' || route.trim() === '') {
    throw new Error('registerRedactionFields needs a non-empty route');
  }
  if (!Array.isArray(fields) || fields.some((field) => typeof field !== 'string' || field.trim() === '')) {
    throw new Error('registerRedactionFields expects an array of non-empty field names');
  }

  const registeredFields = routeRedactionFields.get(route) || new Set();
  for (const field of fields) {
    registeredFields.add(normKey(field));
  }
  routeRedactionFields.set(route, registeredFields);
}

function redactPii(value) {
  let out = value;
  for (const pattern of PII_PATTERNS) {
    out = out.replace(pattern, '[REDACTED_PII]');
  }
  for (const rule of customRules) {
    out = out.replace(rule.pattern, rule.replacement);
  }
  return out;
}

// Scan a string value for secret *shapes* regardless of the key it sits under,
// and escape CR and LF to prevent log injection / log splitting (Issue #499).
function scanString(value) {
  let out = redactWhsec(value);
  out = redactQuerySecrets(out);
  out = redactBearer(out);
  out = redactPii(out);
  out = out.replace(/\r/g, '\\r').replace(/\n/g, '\\n');
  return out;
}

function redactValue(value, key) {
  if (typeof value !== 'string') return '[REDACTED]';
  if (normKey(key).includes('secret') && value.startsWith('whsec_')) {
    return 'whsec_****';
  }
  return '[REDACTED]';
}

// A sensitive-keyed value may itself be a nested object/array (e.g. `secrets`
// is an array of secret-shaped strings). Recurse into it so each leaf is
// redacted by shape/key rather than blanket-replacing the whole structure with
// `[REDACTED]` — which would also lose the `whsec_****` partial reveal.
// Bodies, cookies, passwords, and authorization headers are always redacted entirely.
function redactSensitiveValue(value, key, seen, extraFields) {
  if (isEntirelyRedactedKey(key)) return '[REDACTED]';
  if (typeof value === 'string') return redactValue(value, key);
  if (Array.isArray(value)) {
    return value.map((el) => {
      if (typeof el === 'string') return redactValue(el, key);
      if (el && typeof el === 'object') return redact(el, seen, extraFields);
      return el;
    });
  }
  if (value && typeof value === 'object') return redact(value, seen, extraFields);
  return '[REDACTED]';
}

// Builds a redacted copy instead of mutating `node` in place (#328) — the
// same info object can be logged again or read elsewhere after this format
// runs, and mutating it would silently corrupt that later use. `seen` is a
// Map from original node -> its redacted clone, so a circular reference
// resolves to the already-built clone instead of looping forever or (as a
// mutate-in-place approach would) returning the original, still-unredacted
// node.
function redact(node, seen, extraFields) {
  if (!node || typeof node !== 'object') return node;
  if (seen.has(node)) return seen.get(node);

  if (Array.isArray(node)) {
    const result = [];
    seen.set(node, result);
    for (const el of node) {
      if (typeof el === 'string') {
        result.push(scanString(el));
      } else if (el && typeof el === 'object') {
        result.push(redact(el, seen, extraFields));
      } else {
        result.push(el);
      }
    }
    return result;
  }

  // Spread first so properties `Object.keys` won't enumerate — notably
  // Winston's `Symbol.for('level')`/`Symbol.for('message')` on the
  // top-level `info` object — still survive into the redacted copy.
  const result = { ...node };
  seen.set(node, result);

  for (const key of Object.keys(node)) {
    const val = node[key];

    if (isSensitiveKey(key) || extraFields.has(normKey(key))) {
      result[key] = redactSensitiveValue(val, key, seen, extraFields);
    } else if (typeof val === 'string') {
      result[key] = scanString(val);
    } else if (val && typeof val === 'object') {
      result[key] = redact(val, seen, extraFields);
    }
  }
  return result;
}

function redactInfo(info) {
  // Track visited objects (original -> clone) to avoid infinite recursion
  // on circular structures.
  const route = info && typeof info === 'object'
    ? (typeof info.route === 'string' ? info.route : info.route && info.route.path)
    : null;
  const extraFields = routeRedactionFields.get(route) || new Set();
  return redact(info, new Map(), extraFields);
}

const redactFormat = winston.format(redactInfo);

module.exports = {
  redactInfo,
  redactFormat,
  SENSITIVE_KEYS,
  PII_PATTERNS,
  redactPii,
  setCustomRedactionRules,
  getCustomRedactionRules,
  registerRedactionFields,
};
