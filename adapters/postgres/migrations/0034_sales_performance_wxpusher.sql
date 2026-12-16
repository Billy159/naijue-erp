-- Idempotent migration: Add WxPusher personal WeChat push settings to sales_performance_wecom_config.
BEGIN ISOLATION LEVEL READ COMMITTED;

ALTER TABLE naijue_erp.sales_performance_wecom_config
  ADD COLUMN IF NOT EXISTS wxpusher_app_token text,
  ADD COLUMN IF NOT EXISTS wxpusher_topic_ids text,
  ADD COLUMN IF NOT EXISTS wxpusher_uids text;

COMMIT;
