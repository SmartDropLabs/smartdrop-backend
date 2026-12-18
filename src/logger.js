const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');
const { name: serviceName, version } = require('../package.json');
const { requestContext } = require('./middleware/requestId');
const { redactFormat } = require('./services/logRedaction');
const { nowIso } = require('./utils/dates');

// ==================== LOG LEVEL ====================
const getLogLevel = () => {
  if (process.env.LOG_LEVEL) {
    return process.env.LOG_LEVEL;
  }
  const env = process.env.NODE_ENV || 'development';
  if (env === 'production') return 'info';
  if (env === 'test') return 'warn';
  return 'debug';
};

// ==================== FORMAT DECISION ====================
// Structured (JSON) output is the default in every environment so logs are
// machine-parseable. Set LOG_FORMAT=pretty for human-readable local output.
const logFormat = process.env.LOG_FORMAT || 'json';
const useJsonFormat = logFormat !== 'pretty';

// ==================== LOG SAMPLING ====================
// #734 — high-volume info/debug logs can be sampled down to reduce overload.
// Warn/error are never sampled. Set LOG_SAMPLE_RATE=0.1 to keep 10% of
// info/debug lines. Default 1.0 keeps everything.
const logSampleRate = (() => {
  const raw = parseFloat(process.env.LOG_SAMPLE_RATE);
  return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : 1;
})();

const samplingFormat = winston.format((info) => {
  if (logSampleRate < 1 && (info.level === 'info' || info.level === 'debug')) {
    if (Math.random() >= logSampleRate) return false;
  }
  return info;
});

// ==================== REQUEST CONTEXT ====================
const requestIdFormat = winston.format((info) => {
  const store = requestContext.getStore();
  const requestId = store?.requestId || store?.correlationId || 'system';
  info.requestId = requestId;
  // snake_case alias so structured log output matches the request_id field
  // name used on delivery records and in API responses (issue #250).
  // `requestId` is kept for existing dashboards and queries.
  if (info.request_id === undefined) info.request_id = requestId;
  if (info.correlationId === undefined) info.correlationId = requestId;
  if (info.correlation_id === undefined) info.correlation_id = requestId;
  // Issue #843: emit the W3C trace id (set by tracingMiddleware) on every
  // log line for the request, when distributed tracing is in play.
  if (store?.traceId && info.traceId === undefined) info.traceId = store.traceId;
  return info;
});

const errorTrackerFormat = winston.format((info) => {
  if (info.level === 'error') {
    const errorObj = info.error instanceof Error ? info.error : (info.stack ? info : new Error(info.message || 'Logged Error'));
    const { level, message, timestamp, ...extra } = info;
    require('./services/errorTracker').captureException(errorObj, extra);
  }
  return info;
});

// ==================== BASE FORMATS ====================
const baseFormats = [
  samplingFormat(),
  winston.format.timestamp({ format: () => nowIso() }),
  winston.format.errors({ stack: true }),
  requestIdFormat(),
  redactFormat(),
  errorTrackerFormat(),
];

// ==================== JSON FORMAT ====================
const jsonFormat = winston.format.combine(
  ...baseFormats,
  winston.format.json()
);

// ==================== PRETTY FORMAT ====================
const prettyFormat = winston.format.combine(
  ...baseFormats,
  winston.format.colorize(),
  winston.format.printf(({ timestamp, level, message, stack, ...meta }) => {
    // request_id is a snake_case alias of requestId (issue #250); printing
    // both would duplicate the same value in every pretty-formatted line.
    const { service, version: ver, request_id: _requestIdAlias, ...rest } = meta;
    const metaStr = Object.keys(rest).length
      ? ` ${JSON.stringify(rest)}`
      : '';

    return `${timestamp} [${level}] [${service}@${ver}] ${message}${metaStr}${stack ? `\n${stack}` : ''}`;
  })
);

// ==================== TRANSPORTS ====================
const transports = [
  new winston.transports.Console({
    format: useJsonFormat ? jsonFormat : prettyFormat
  })
];

// Optional file logging
if (process.env.LOG_FILE_PATH) {
  transports.push(
    new DailyRotateFile({
      filename: `${process.env.LOG_FILE_PATH}/application-%DATE%.log`,
      datePattern: 'YYYY-MM-DD',
      // Issue #494 — winston-daily-rotate-file resolves %DATE% from the host
      // wall clock by default, so two servers in different time zones named
      // (and rotated) the same UTC log window differently. utc: true pins the
      // filename/rotation date to UTC.
      utc: true,
      zippedArchive: true,
      maxSize: '20m',
      maxFiles: '14d',
      format: jsonFormat
    })
  );
}

// ==================== LOGGER ====================
const logger = winston.createLogger({
  level: getLogLevel(),
  defaultMeta: { service: serviceName, version },
  transports,
  exitOnError: false
});

// #524 — Runtime log level configuration
const VALID_LEVELS = ['debug', 'info', 'warn', 'error'];

function setLogLevel(level) {
  if (!VALID_LEVELS.includes(level)) {
    throw new Error(`Invalid log level: ${level}. Must be one of: ${VALID_LEVELS.join(', ')}`);
  }
  logger.level = level;
  logger.info(`Log level changed to ${level}`);
  return level;
}

function getCurrentLogLevel() {
  return logger.level;
}

module.exports = logger;
module.exports.setLogLevel = setLogLevel;
module.exports.getCurrentLogLevel = getCurrentLogLevel;
module.exports.VALID_LEVELS = VALID_LEVELS;
