-- Issue #846: index for the webhook retry worker scan
--
-- Retry state lives on webhook_deliveries (status, next_retry_at). The retry
-- worker repeatedly selects due deliveries:
--   SELECT id FROM webhook_deliveries
--   WHERE status IN ('pending', 'failed') AND next_retry_at <= now()
--   ORDER BY next_retry_at LIMIT n;
-- A composite (status, next_retry_at) index lets that scan read only due rows
-- in order instead of sequentially scanning the whole table.

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_status_next_retry
  ON webhook_deliveries(status, next_retry_at);

COMMENT ON INDEX idx_webhook_deliveries_status_next_retry IS 'Backs the webhook retry worker due-row scan';

-- Query plan note: EXPLAIN on the query above should show an Index Scan (or
-- Bitmap Index Scan) on idx_webhook_deliveries_status_next_retry rather than a
-- Seq Scan.

-- Rollback (run only when intentionally reverting this migration):
-- DROP INDEX IF EXISTS idx_webhook_deliveries_status_next_retry;
