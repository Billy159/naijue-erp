-- Idempotent migration: Sales performance report WeCom webhook settings & push log.
BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE TABLE IF NOT EXISTS naijue_erp.sales_performance_wecom_config (
  id text PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  webhook_url text,
  daily_enabled boolean NOT NULL DEFAULT false,
  weekly_enabled boolean NOT NULL DEFAULT false,
  monthly_enabled boolean NOT NULL DEFAULT false,
  push_time text NOT NULL DEFAULT '22:00' CHECK (push_time ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'),
  updated_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
ALTER TABLE naijue_erp.sales_performance_wecom_config OWNER TO erp35_owner_20261110_r3;

INSERT INTO naijue_erp.sales_performance_wecom_config (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS naijue_erp.sales_performance_wecom_log (
  id uuid PRIMARY KEY,
  trigger_kind text NOT NULL CHECK (trigger_kind IN ('SCHEDULED', 'MANUAL', 'TEST')),
  period_kind text NOT NULL CHECK (period_kind IN ('DAY', 'WEEK', 'MONTH')),
  period_key text NOT NULL CHECK (length(period_key) > 0),
  status text NOT NULL CHECK (status IN ('SENDING', 'SENT', 'FAILED')),
  error_message text,
  triggered_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  created_at timestamp with time zone NOT NULL DEFAULT now()
);
ALTER TABLE naijue_erp.sales_performance_wecom_log OWNER TO erp35_owner_20261110_r3;

DROP INDEX IF EXISTS naijue_erp.sales_performance_wecom_scheduled_uniq;
CREATE UNIQUE INDEX IF NOT EXISTS sales_performance_wecom_scheduled_uniq
  ON naijue_erp.sales_performance_wecom_log (period_kind, period_key)
  WHERE trigger_kind = 'SCHEDULED' AND status IN ('SENDING', 'SENT');

CREATE INDEX IF NOT EXISTS sales_performance_wecom_log_created_idx
  ON naijue_erp.sales_performance_wecom_log (created_at DESC);

GRANT SELECT, INSERT, UPDATE ON TABLE
  naijue_erp.sales_performance_wecom_config,
  naijue_erp.sales_performance_wecom_log
  TO erp_unified27_runtime_2393dbc6db9581c2;

COMMIT;
