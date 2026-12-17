'use strict';

const { escapeAttr } = require('./htmlEscape');

/**
 * #863 — Allowlist-based HTML sanitizing.
 *
 * The previous approach relied on block-listing dangerous constructs, which
 * is bypassable (mutation XSS, unknown tags, malformed markup). Sanitizing is
 * now strictly allowlist-based:
 *
 * - Only tags present in ALLOWED_TAGS survive; every other tag's markup is
 *   dropped while its inner text is kept (escaped).
 * - Only attributes present in the per-tag/global allowlist survive; all
 *   other attributes (event handlers, style, form/action, etc.) are stripped.
 * - Allowed attribute values are re-encoded with escapeAttr (#862), and URL
 *   attributes must resolve to an http(s), mailto, or relative target.
 * - Comments, CDATA sections, doctypes, and processing instructions are
 *   removed outright.
 * - Everything that is not an allowed tag is rendered as escaped text via
 *   escapeHtml, so no untrusted markup can reach the output verbatim.
 *
 * Stored data is never mutated by this module; sanitizing happens at render
 * boundaries only, so signatures, passwords, Stellar public keys, and names
 * with apostrophes (e.g. O'Connor) survive intact in storage.
 */

const ALLOWED_TAGS = new Set([
  'a', 'b', 'blockquote', 'br', 'code', 'em', 'h1', 'h2', 'h3', 'h4', 'h5',
  'h6', 'i', 'li', 'ol', 'p', 'pre', 's', 'span', 'strong', 'u', 'ul',
]);

const VOID_TAGS = new Set(['br']);

// Attributes allowed on every allowed tag. Intentionally tiny: no style, no
// event handlers, nothing that can change document behavior.
const GLOBAL_ALLOWED_ATTRS = new Set(['dir', 'lang', 'title']);

// Per-tag attribute allowlist. Only <a href> may carry a URL, and it is
// scheme-checked in sanitizeAttrValue below.
const TAG_ALLOWED_ATTRS = {
  a: new Set(['href']),
};

const URL_SCHEME_ALLOWLIST = new Set(['http:', 'https:', 'mailto:']);

const TAG_PATTERN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/?[a-zA-Z][^>]*>/g;
const ATTR_PATTERN = /([^\s"'>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
const TAG_NAME_PATTERN = /^<\/?\s*([a-zA-Z][a-zA-Z0-9-]*)/;
const SAFE_HREF_PATTERN = /^(?:https?:|mailto:|\/|\.\/|\.\.\/|#)/i;

/**
 * Escapes user text for safe HTML output rendering at output boundaries (#459).
 *
 * @param {string} str - Raw string to escape
 * @returns {string} HTML-escaped string
 */
function escapeHtml(str) {
  if (typeof str !== 'string') return str;
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validates and normalizes an allowed attribute value.
 *
 * URL-valued attributes (`href`) must match the safe-href pattern; anything
 * scheme-relative like `javascript:` or `data:` is rejected outright.
 *
 * @param {string} name - Attribute name (lowercased)
 * @param {string} value - Raw attribute value
 * @returns {string|null} Escaped safe value, or null when the value is unsafe
 */
function sanitizeAttrValue(name, value) {
  if (name === 'href') {
    const trimmed = String(value).trim().replace(/[\u0000-\u001f]/g, '');
    if (!SAFE_HREF_PATTERN.test(trimmed)) return null;
    return escapeAttr(trimmed);
  }
  return escapeAttr(value);
}

/**
 * Rebuilds an allowed start tag with only allowlisted attributes.
 *
 * @param {string} tagName - Lowercased tag name
 * @param {string} attrSource - Raw attribute section of the original tag
 * @returns {string} Sanitized start tag markup
 */
function buildSanitizedStartTag(tagName, attrSource) {
  const globalAttrs = GLOBAL_ALLOWED_ATTRS;
  const tagAttrs = TAG_ALLOWED_ATTRS[tagName] || new Set();

  const attrs = [];
  let match;
  ATTR_PATTERN.lastIndex = 0;
  while ((match = ATTR_PATTERN.exec(attrSource)) !== null) {
    const name = String(match[1]).toLowerCase();
    if (!globalAttrs.has(name) && !tagAttrs.has(name)) continue;
    const rawValue = match[2] ?? match[3] ?? match[4] ?? '';
    const safeValue = sanitizeAttrValue(name, rawValue);
    if (safeValue === null) continue;
    attrs.push(`${name}="${safeValue}"`);
  }

  const attrSuffix = attrs.length > 0 ? ` ${attrs.join(' ')}` : '';
  const voidSuffix = VOID_TAGS.has(tagName) ? '/' : '';
  return `<${tagName}${attrSuffix}${voidSuffix}>`;
}

/**
 * Converts one raw markup token into its sanitized replacement.
 *
 * @param {string} token - A full tag/comment/doctype match
 * @returns {string} Sanitized markup (empty string when the token is dropped)
 */
function processTagToken(token) {
  // Comments, CDATA, doctypes, and processing instructions never survive.
  if (!/^<[a-zA-Z]/.test(token)) return '';

  const nameMatch = TAG_NAME_PATTERN.exec(token);
  if (!nameMatch) return '';

  const tagName = nameMatch[1].toLowerCase();
  if (!ALLOWED_TAGS.has(tagName)) return '';

  if (/^<\//.test(token)) return `</${tagName}>`;

  const attrSource = token.slice(nameMatch[0].length).replace(/\/$/, '');
  return buildSanitizedStartTag(tagName, attrSource);
}

/**
 * Sanitizes an untrusted HTML fragment against the explicit allowlists.
 *
 * Any tag or attribute not explicitly allowlisted is removed; retained text
 * is HTML-escaped. The result is safe to embed in an HTML document body.
 *
 * @param {string} html - Untrusted markup
 * @returns {string} Sanitized markup
 */
function sanitizeHtml(html) {
  if (html == null) return '';
  const input = String(html);

  TAG_PATTERN.lastIndex = 0;
  let out = '';
  let cursor = 0;
  let match;

  while ((match = TAG_PATTERN.exec(input)) !== null) {
    out += escapeHtml(input.slice(cursor, match.index));
    out += processTagToken(match[0]);
    cursor = match.index + match[0].length;
  }
  out += escapeHtml(input.slice(cursor));

  return out;
}

module.exports = {
  ALLOWED_TAGS,
  escapeHtml,
  sanitizeHtml,
};
