-- Idempotent migration: choose which day's data the WeCom schedule sends.
BEGIN ISOLATION LEVEL READ COMMITTED;

ALTER TABLE naijue_erp.sales_performance_wecom_config
  ADD COLUMN IF NOT EXISTS push_day_mode text NOT NULL DEFAULT 'SAME_DAY'
    CONSTRAINT sales_performance_wecom_push_day_mode_check
    CHECK (push_day_mode IN ('SAME_DAY', 'PREVIOUS_DAY'));

COMMIT;
