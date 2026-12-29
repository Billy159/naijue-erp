BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE TABLE IF NOT EXISTS naijue_erp.buying_scout_supplier (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) > 0 AND length(name) <= 80),
  color_hex text NOT NULL DEFAULT '#7c3aed',
  created_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE naijue_erp.buying_scout_supplier OWNER TO erp35_owner_20261110_r3;
CREATE UNIQUE INDEX IF NOT EXISTS buying_scout_supplier_name_uidx ON naijue_erp.buying_scout_supplier (lower(trim(name)));
ALTER TABLE naijue_erp.buying_scout_supplier ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.buying_scout_supplier;
CREATE POLICY standard_published_runtime ON naijue_erp.buying_scout_supplier
  TO erp_unified27_runtime_2393dbc6db9581c2
  USING ((SELECT naijue_erp.standard_business_ready()))
  WITH CHECK (naijue_erp.standard_business_ready());
REVOKE ALL ON TABLE naijue_erp.buying_scout_supplier FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE naijue_erp.buying_scout_supplier TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE TABLE IF NOT EXISTS naijue_erp.buying_scout_item (
  id uuid PRIMARY KEY,
  supplier_id uuid NOT NULL REFERENCES naijue_erp.buying_scout_supplier(id) ON DELETE CASCADE,
  purchase_price numeric(12,2) CHECK (purchase_price IS NULL OR purchase_price >= 0),
  status text NOT NULL DEFAULT 'WAIT' CHECK (status IN ('MUST', 'WAIT', 'HAGGLE', 'DROP')),
  tags jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(tags) = 'array'),
  note text NOT NULL DEFAULT '',
  created_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE naijue_erp.buying_scout_item OWNER TO erp35_owner_20261110_r3;
CREATE INDEX IF NOT EXISTS buying_scout_item_supplier_idx ON naijue_erp.buying_scout_item (supplier_id, created_at DESC);
ALTER TABLE naijue_erp.buying_scout_item ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.buying_scout_item;
CREATE POLICY standard_published_runtime ON naijue_erp.buying_scout_item
  TO erp_unified27_runtime_2393dbc6db9581c2
  USING ((SELECT naijue_erp.standard_business_ready()))
  WITH CHECK (naijue_erp.standard_business_ready());
REVOKE ALL ON TABLE naijue_erp.buying_scout_item FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE naijue_erp.buying_scout_item TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE TABLE IF NOT EXISTS naijue_erp.buying_scout_photo (
  id uuid PRIMARY KEY,
  item_id uuid NOT NULL REFERENCES naijue_erp.buying_scout_item(id) ON DELETE CASCADE,
  display_order integer NOT NULL DEFAULT 0 CHECK (display_order >= 0 AND display_order < 9),
  file_path text NOT NULL CHECK (length(file_path) > 0),
  thumb_path text NOT NULL CHECK (length(thumb_path) > 0),
  mime text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
  byte_size bigint NOT NULL CHECK (byte_size > 0 AND byte_size <= 8388608),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE naijue_erp.buying_scout_photo OWNER TO erp35_owner_20261110_r3;
CREATE INDEX IF NOT EXISTS buying_scout_photo_item_idx ON naijue_erp.buying_scout_photo (item_id, display_order ASC, created_at ASC);
ALTER TABLE naijue_erp.buying_scout_photo ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.buying_scout_photo;
CREATE POLICY standard_published_runtime ON naijue_erp.buying_scout_photo
  TO erp_unified27_runtime_2393dbc6db9581c2
  USING ((SELECT naijue_erp.standard_business_ready()))
  WITH CHECK (naijue_erp.standard_business_ready());
REVOKE ALL ON TABLE naijue_erp.buying_scout_photo FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE naijue_erp.buying_scout_photo TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE TABLE IF NOT EXISTS naijue_erp.buying_scout_config (
  id integer PRIMARY KEY CHECK (id = 1),
  public_token text NOT NULL CHECK (length(public_token) >= 16),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE naijue_erp.buying_scout_config OWNER TO erp35_owner_20261110_r3;
INSERT INTO naijue_erp.buying_scout_config (id, public_token)
VALUES (1, substr(replace(gen_random_uuid()::text, '-', ''), 1, 24))
ON CONFLICT (id) DO NOTHING;

ALTER TABLE naijue_erp.buying_scout_config ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.buying_scout_config;
CREATE POLICY standard_published_runtime ON naijue_erp.buying_scout_config
  TO erp_unified27_runtime_2393dbc6db9581c2
  USING ((SELECT naijue_erp.standard_business_ready()))
  WITH CHECK (naijue_erp.standard_business_ready());
REVOKE ALL ON TABLE naijue_erp.buying_scout_config FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE naijue_erp.buying_scout_config TO erp_unified27_runtime_2393dbc6db9581c2;

COMMIT;
