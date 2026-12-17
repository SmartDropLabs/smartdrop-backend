'use strict';

const {
  escapeAttr,
  escapeHtml,
  renderSafeErrorHtml,
} = require('../src/utils/htmlEscape');
const {
  escapeHtml: escapeHtmlFromSanitizer,
  sanitizeHtml,
} = require('../src/utils/sanitizeHtml');
const { isTransientError } = require('../src/jobs/retryWrapper');
const AppError = require('../src/errors/AppError');

describe('#862 — attribute-context escaping (utils/htmlEscape.js)', () => {
  test('escapeAttr encodes quote characters so attribute values cannot break out', () => {
    expect(escapeAttr('safe')).toBe('safe');
    expect(escapeAttr('say "hi"')).toBe('say &quot;hi&quot;');
    expect(escapeAttr("it's")).toBe('it&#39;s');
    expect(escapeAttr('a`b=c')).toBe('a&#96;b&#61;c');
    expect(escapeAttr('<img src=x onerror=alert(1)>'))
      .toBe('&lt;img src=x onerror=alert(1)&gt;');
  });

  test('escapeAttr returns an empty string for null/undefined', () => {
    expect(escapeAttr(null)).toBe('');
    expect(escapeAttr(undefined)).toBe('');
  });

  test('escapeHtml remains available for text-node contexts and escapes quotes', () => {
    expect(escapeHtml('<b>&"\'')).toBe('&lt;b&gt;&amp;&quot;&#39;');
    expect(escapeHtmlFromSanitizer('<b>&"\'')).toBe('&lt;b&gt;&amp;&quot;&#39;');
  });

  test('renderSafeErrorHtml escapes title, message and status in all contexts', () => {
    const html = renderSafeErrorHtml({
      title: '"onerror="alert(1)',
      message: "<script>alert('x')</script>",
      statusCode: 503,
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;onerror=&quot;alert(1)');
    expect(html).toContain('&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;');
  });
});

describe('#863 — allowlist-based HTML sanitizing (utils/sanitizeHtml.js)', () => {
  test('keeps allowlisted tags and strips disallowed tags while keeping text', () => {
    const out = sanitizeHtml('<p>Hello <strong>world</strong> <script>alert(1)</script>ok</p>');
    expect(out).toBe('<p>Hello <strong>world</strong> alert(1)ok</p>');
  });

  test('strips event-handler and unknown attributes from allowed tags', () => {
    const out = sanitizeHtml(
      '<a href="https://example.com" onclick="alert(1)" class="evil" target="_blank">x</a>'
    );
    expect(out).toBe('<a href="https://example.com">x</a>');
  });

  test('drops javascript: and data: hrefs but keeps safe schemes', () => {
    expect(sanitizeHtml('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>');
    expect(sanitizeHtml('<a href="JAVASCRIPT:alert(1)">x</a>')).toBe('<a>x</a>');
    expect(sanitizeHtml('<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>')).toBe('<a>x</a>');
    expect(sanitizeHtml('<a href="https://ok.example/path?a=1">x</a>'))
      .toBe('<a href="https://ok.example/path?a=1">x</a>');
    expect(sanitizeHtml('<a href="mailto:a@b.example">x</a>'))
      .toBe('<a href="mailto:a@b.example">x</a>');
    expect(sanitizeHtml('<a href="/relative/path">x</a>')).toBe('<a href="/relative/path">x</a>');
  });

  test('keeps allowlisted global attributes and encodes their values', () => {
    const out = sanitizeHtml('<span lang="en" title=\'He said "hi"\'>x</span>');
    expect(out).toBe('<span lang="en" title="He said &quot;hi&quot;">x</span>');
  });

  test('removes comments, CDATA and stray markup entirely', () => {
    expect(sanitizeHtml('a<!-- secret -->b')).toBe('ab');
    expect(sanitizeHtml('a<![CDATA[<script>alert(1)</script>]]>b')).toBe('ab');
    expect(sanitizeHtml('<!DOCTYPE html>hi')).toBe('hi');
  });

  test('escapes bare text instead of passing markup through', () => {
    expect(sanitizeHtml('1 < 2 && 3 > 2')).toBe('1 &lt; 2 &amp;&amp; 3 &gt; 2');
  });

  test('handles non-string input without throwing', () => {
    expect(sanitizeHtml(null)).toBe('');
    expect(sanitizeHtml(undefined)).toBe('');
  });
});

describe('#859 — retryable vs fatal error classification (jobs/retryWrapper.js)', () => {
  test('HTTP 4xx validation/auth/not-found errors are permanent and not retried', () => {
    expect(isTransientError(new AppError('INVALID_INPUT', 'bad', 400))).toBe(false);
    expect(isTransientError(new AppError('UNAUTHORIZED', 'bad key', 401))).toBe(false);
    expect(isTransientError(new AppError('FORBIDDEN', 'no', 403))).toBe(false);
    expect(isTransientError(new AppError('NOT_FOUND', 'gone', 404))).toBe(false);
    expect(isTransientError(new AppError('CONFLICT', 'dup', 409))).toBe(false);
    expect(isTransientError(new AppError('UNPROCESSABLE', 'bad', 422))).toBe(false);
  });

  test('429 rate limits and 408 timeouts remain retryable', () => {
    expect(isTransientError(new AppError('RATE_LIMITED', 'slow down', 429))).toBe(true);
    expect(isTransientError(new AppError('TIMEOUT', 'retry', 408))).toBe(true);

    const axios429 = new Error('Request failed with status code 429');
    axios429.response = { status: 429 };
    expect(isTransientError(axios429)).toBe(true);

    const axios408 = new Error('Request failed with 408');
    axios408.response = { status: 408 };
    expect(isTransientError(axios408)).toBe(true);
  });

  test('plain errors without transient signals are fatal (default-deny)', () => {
    expect(isTransientError(new Error('anything'))).toBe(false);
    expect(isTransientError(new Error('validation failed: recipient missing'))).toBe(false);
  });

  test('network, 5xx and SMTP 4xx signals remain retryable', () => {
    const connReset = new Error('read ECONNRESET');
    connReset.code = 'ECONNRESET';
    expect(isTransientError(connReset)).toBe(true);

    const aborted = new Error('timeout of 10000ms exceeded');
    aborted.code = 'ECONNABORTED';
    expect(isTransientError(aborted)).toBe(true);

    expect(isTransientError(new AppError('SERVICE_UNAVAILABLE', 'down', 503))).toBe(true);

    const smtp421 = new Error('421 Try again later');
    smtp421.responseCode = 421;
    expect(isTransientError(smtp421)).toBe(true);

    const smtp550 = new Error('550 No such user');
    smtp550.responseCode = 550;
    expect(isTransientError(smtp550)).toBe(false);
  });

  test('explicit nonRetryable flag wins over transient codes', () => {
    const err = new Error('reset');
    err.code = 'ECONNRESET';
    err.nonRetryable = true;
    expect(isTransientError(err)).toBe(false);
  });

  test('runtime language errors stay fatal', () => {
    expect(isTransientError(new TypeError('x is not a function'))).toBe(false);
    expect(isTransientError(new SyntaxError('unexpected token'))).toBe(false);
  });
});

describe('#860 — webhook retry worker env knobs (config + worker wiring)', () => {
  test('config exposes operator-tunable retryBatchSize and maxAttempts with sane bounds', () => {
    const config = require('../src/config');
    expect(config.webhooks.retryBatchSize).toBeGreaterThan(0);
    expect(config.webhooks.maxAttempts).toBeGreaterThan(0);
    expect(Number.isInteger(config.webhooks.retryBatchSize)).toBe(true);
    expect(Number.isInteger(config.webhooks.maxAttempts)).toBe(true);
  });

  test('invalid or out-of-range env values fall back to defaults rather than NaN/0', () => {
    const config = require('../src/config');
    const originalBatch = process.env.WEBHOOK_RETRY_BATCH;
    const originalMax = process.env.WEBHOOK_MAX_ATTEMPTS;
    const originalPoll = process.env.WEBHOOK_RETRY_POLL_MS;
    process.env.WEBHOOK_RETRY_BATCH = 'not-a-number';
    process.env.WEBHOOK_MAX_ATTEMPTS = '0';
    process.env.WEBHOOK_RETRY_POLL_MS = '999999999';
    try {
      const reloaded = config.reload();
      expect(reloaded.webhooks.retryBatchSize).toBe(25);
      expect(reloaded.webhooks.maxAttempts).toBe(3);
      expect(reloaded.webhooks.retryPollMs).toBe(5000);
    } finally {
      if (originalBatch === undefined) delete process.env.WEBHOOK_RETRY_BATCH;
      else process.env.WEBHOOK_RETRY_BATCH = originalBatch;
      if (originalMax === undefined) delete process.env.WEBHOOK_MAX_ATTEMPTS;
      else process.env.WEBHOOK_MAX_ATTEMPTS = originalMax;
      if (originalPoll === undefined) delete process.env.WEBHOOK_RETRY_POLL_MS;
      else process.env.WEBHOOK_RETRY_POLL_MS = originalPoll;
      config.reload();
    }
  });
});
