const { z } = require('zod');

const paginationSchema = z.object({
  page: z.number(),
  limit: z.number(),
  total: z.number(),
  total_pages: z.number(),
  has_next: z.boolean(),
  has_prev: z.boolean(),
});

const paginatedResponseSchema = z.object({
  data: z.array(z.any()),
  pagination: paginationSchema,
});

// Server-side ceiling for page size (#848): clients cannot request huge pages.
const MAX_PAGE_SIZE = 100;

function clampPageSize(value, fallback = 20) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, MAX_PAGE_SIZE);
}

module.exports = {
  MAX_PAGE_SIZE,
  clampPageSize,
  paginationSchema,
  paginatedResponseSchema,
};