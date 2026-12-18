"use strict";

const AppError = require("../errors/AppError");

function flattenZodIssues(error) {
  return error.issues.reduce((fields, issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "_root";
    fields[path] = fields[path] || [];
    fields[path].push(issue.message);
    return fields;
  }, {});
}

/**
 * Machine-readable field errors (#844): one `{ field, code }` entry per zod
 * issue, where `code` is the zod issue code (e.g. `invalid_type`, `too_small`,
 * `unrecognized_keys`).
 */
function toFieldErrorCodes(error) {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join(".") : "_root",
    code: issue.code,
  }));
}

function enforceStrictSchema(schema) {
  if (schema && typeof schema.strict === "function") {
    try {
      return schema.strict();
    } catch {
      return schema;
    }
  }
  return schema;
}

function validate(schema, source = "body", options = { strict: true }) {
  const effectiveSchema = options.strict !== false ? enforceStrictSchema(schema) : schema;

  return (req, _res, next) => {
    const rawInput = req[source] ?? {};
    const result = effectiveSchema.safeParse(rawInput);
    if (!result.success) {
      return next(
        new AppError("VALIDATION_ERROR", "Validation failed", 400, {
          fields: flattenZodIssues(result.error),
          errors: toFieldErrorCodes(result.error),
        }),
      );
    }

    req.validated = {
      ...(req.validated || {}),
      [source]: result.data,
    };
    return next();
  };
}

module.exports = {
  flattenZodIssues,
  toFieldErrorCodes,
  validate,
  enforceStrictSchema,
};
