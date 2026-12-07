-- Idempotent migration: Replenishment Orders (补货表) schema, sequence, RLS and runtime grants.
BEGIN ISOLATION LEVEL READ COMMITTED;
CREATE TABLE IF NOT EXISTS naijue_erp.replenishment_config (
  id integer PRIMARY KEY CHECK (id = 1),
  public_token text NOT NULL, print_token text NOT NULL,
  source_warehouse_id uuid REFERENCES naijue_erp.warehouse(id),
  print_window_start text NOT NULL DEFAULT '08:30' CHECK (print_window_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  print_window_end text NOT NULL DEFAULT '20:30' CHECK (print_window_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  buffer_minutes integer NOT NULL DEFAULT 10 CHECK (buffer_minutes >= 0 AND buffer_minutes <= 120),
  sf_sender_phone_last4 text NOT NULL DEFAULT '1881',
  logistics_api_url text, logistics_api_key text, printer_name text,
  printer_status text NOT NULL DEFAULT 'OFFLINE' CHECK (printer_status = ANY (ARRAY['ONLINE'::text,'ERROR'::text,'OFFLINE'::text])),
  printer_error_message text, printer_heartbeat_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE naijue_erp.replenishment_config OWNER TO erp35_owner_20261110_r3;
CREATE TABLE IF NOT EXISTS naijue_erp.replenishment_order (
  id uuid PRIMARY KEY, number text NOT NULL UNIQUE, business_date date NOT NULL,
  hall_id uuid NOT NULL REFERENCES naijue_erp.hall(id), store_name_snapshot text NOT NULL,
  author_name text NOT NULL, created_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  source text NOT NULL DEFAULT 'ERP' CHECK (source = ANY (ARRAY['ERP'::text,'WECHAT'::text])),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status = ANY (ARRAY['PENDING'::text,'COMPLETED'::text,'WITHDRAWN'::text])),
  client_request_key text UNIQUE,
  note text, print_ready_at timestamptz NOT NULL,
  print_status text NOT NULL DEFAULT 'PENDING' CHECK (print_status = ANY (ARRAY['PENDING'::text,'PRINTED'::text])),
  print_claimed_at timestamptz, print_claim_source text,
  printed_at timestamptz, agent_acked_at timestamptz, last_confirmed_claim_at timestamptz, print_count integer NOT NULL DEFAULT 0 CHECK (print_count >= 0),
  trackings jsonb NOT NULL DEFAULT '[]'::jsonb, completed_at timestamptz,
  completed_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  linked_transfer_id uuid REFERENCES naijue_erp.transfer_header(id),
  transfer_claim_key text, transfer_claim_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE naijue_erp.replenishment_order OWNER TO erp35_owner_20261110_r3;
CREATE INDEX IF NOT EXISTS replenishment_order_list_idx ON naijue_erp.replenishment_order (created_at DESC, id DESC) WHERE (status <> 'WITHDRAWN'::text);
CREATE INDEX IF NOT EXISTS replenishment_order_hall_idx ON naijue_erp.replenishment_order (hall_id, created_at DESC) WHERE (status <> 'WITHDRAWN'::text);
CREATE INDEX IF NOT EXISTS replenishment_order_print_queue_idx ON naijue_erp.replenishment_order (print_ready_at ASC) WHERE (status = 'PENDING'::text AND print_status = 'PENDING'::text);
CREATE INDEX IF NOT EXISTS replenishment_order_business_date_idx ON naijue_erp.replenishment_order (business_date DESC, id DESC);
CREATE TABLE IF NOT EXISTS naijue_erp.replenishment_line (
  id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES naijue_erp.replenishment_order(id) ON DELETE CASCADE,
  line_no integer NOT NULL CHECK (line_no > 0), sku_id uuid NOT NULL REFERENCES naijue_erp.sku(id),
  product_id uuid NOT NULL, quantity integer NOT NULL CHECK (quantity > 0),
  product_code_snapshot text NOT NULL, product_name_snapshot text NOT NULL, category_name_snapshot text,
  color_name_snapshot text NOT NULL, fit_name_snapshot text, size_name_snapshot text NOT NULL
);
ALTER TABLE naijue_erp.replenishment_line OWNER TO erp35_owner_20261110_r3;
CREATE INDEX IF NOT EXISTS replenishment_line_order_idx ON naijue_erp.replenishment_line (order_id, line_no ASC);
CREATE INDEX IF NOT EXISTS replenishment_line_sku_idx ON naijue_erp.replenishment_line (sku_id);
CREATE TABLE IF NOT EXISTS naijue_erp.replenishment_tracking_cache (
  tracking_no text PRIMARY KEY, carrier text NOT NULL, phone_last4 text,
  is_signed boolean NOT NULL DEFAULT false, tracks jsonb NOT NULL DEFAULT '[]'::jsonb, fetched_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE naijue_erp.replenishment_tracking_cache OWNER TO erp35_owner_20261110_r3;
CREATE SEQUENCE IF NOT EXISTS naijue_erp.replenishment_order_number_seq START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;
ALTER SEQUENCE naijue_erp.replenishment_order_number_seq OWNER TO erp35_owner_20261110_r3;
INSERT INTO naijue_erp.replenishment_config (id, public_token, print_token, source_warehouse_id, print_window_start, print_window_end, buffer_minutes, sf_sender_phone_last4)
SELECT 1,
  substr(md5(random()::text || clock_timestamp()::text || pg_backend_pid()::text), 1, 24),
  substr(md5(random()::text || clock_timestamp()::text || 'p1') || md5(random()::text || clock_timestamp()::text || 'p2'), 1, 36),
  (SELECT w.id FROM naijue_erp.warehouse w WHERE w.enabled = true AND w.name LIKE '%多立方%' ORDER BY w.name ASC LIMIT 1), '08:30', '20:30', 10, '1881'
WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.replenishment_config WHERE id = 1);
ALTER TABLE naijue_erp.replenishment_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE naijue_erp.replenishment_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE naijue_erp.replenishment_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE naijue_erp.replenishment_tracking_cache ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.replenishment_config;
CREATE POLICY standard_published_runtime ON naijue_erp.replenishment_config TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready());
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.replenishment_order;
CREATE POLICY standard_published_runtime ON naijue_erp.replenishment_order TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready());
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.replenishment_line;
CREATE POLICY standard_published_runtime ON naijue_erp.replenishment_line TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready());
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.replenishment_tracking_cache;
CREATE POLICY standard_published_runtime ON naijue_erp.replenishment_tracking_cache TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready());
REVOKE ALL ON TABLE naijue_erp.replenishment_config, naijue_erp.replenishment_order, naijue_erp.replenishment_line, naijue_erp.replenishment_tracking_cache FROM PUBLIC;
REVOKE ALL ON SEQUENCE naijue_erp.replenishment_order_number_seq FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE naijue_erp.replenishment_config TO erp_unified27_runtime_2393dbc6db9581c2;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE naijue_erp.replenishment_order, naijue_erp.replenishment_line, naijue_erp.replenishment_tracking_cache TO erp_unified27_runtime_2393dbc6db9581c2;
GRANT SELECT, USAGE, UPDATE ON SEQUENCE naijue_erp.replenishment_order_number_seq TO erp_unified27_runtime_2393dbc6db9581c2;
COMMIT;
