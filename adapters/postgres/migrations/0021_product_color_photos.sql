-- Idempotent migration: Product Color Photos (商品款号+颜色实拍图) schema, RLS and runtime grants.
BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE TABLE IF NOT EXISTS naijue_erp.product_color_photo_config (
  id integer PRIMARY KEY CHECK (id = 1),
  public_token text NOT NULL CHECK (length(public_token) >= 16),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE naijue_erp.product_color_photo_config OWNER TO erp35_owner_20261110_r3;

CREATE TABLE IF NOT EXISTS naijue_erp.product_color_photo (
  id uuid PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES naijue_erp.product(id) ON DELETE CASCADE,
  color_id uuid NOT NULL REFERENCES naijue_erp.color(id),
  slot text NOT NULL CHECK (slot = ANY (ARRAY['FRONT'::text, 'BACK'::text, 'HANG_TAG'::text, 'DETAIL'::text])),
  file_path text NOT NULL CHECK (length(file_path) > 0),
  thumb_path text NOT NULL CHECK (length(thumb_path) > 0),
  mime text NOT NULL CHECK (mime = ANY (ARRAY['image/png'::text, 'image/jpeg'::text, 'image/webp'::text])),
  byte_size bigint NOT NULL CHECK (byte_size > 0 AND byte_size <= 8388608),
  display_order integer NOT NULL DEFAULT 0,
  source text NOT NULL DEFAULT 'MOBILE' CHECK (source = ANY (ARRAY['MOBILE'::text, 'WEB'::text])),
  uploaded_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE naijue_erp.product_color_photo OWNER TO erp35_owner_20261110_r3;

CREATE UNIQUE INDEX IF NOT EXISTS product_color_photo_single_slot_uidx
  ON naijue_erp.product_color_photo (product_id, color_id, slot)
  WHERE (slot <> 'DETAIL'::text);

CREATE INDEX IF NOT EXISTS product_color_photo_product_color_idx
  ON naijue_erp.product_color_photo (product_id, color_id, slot, display_order ASC, created_at ASC);

INSERT INTO naijue_erp.product_color_photo_config (id, public_token)
SELECT 1, substr(md5(random()::text || clock_timestamp()::text || pg_backend_pid()::text || 'photo'), 1, 24)
WHERE NOT EXISTS (SELECT 1 FROM naijue_erp.product_color_photo_config WHERE id = 1);

ALTER TABLE naijue_erp.product_color_photo_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE naijue_erp.product_color_photo ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.product_color_photo_config;
CREATE POLICY standard_published_runtime ON naijue_erp.product_color_photo_config
  TO erp_unified27_runtime_2393dbc6db9581c2
  USING ((SELECT naijue_erp.standard_business_ready()))
  WITH CHECK (naijue_erp.standard_business_ready());

DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.product_color_photo;
CREATE POLICY standard_published_runtime ON naijue_erp.product_color_photo
  TO erp_unified27_runtime_2393dbc6db9581c2
  USING ((SELECT naijue_erp.standard_business_ready()))
  WITH CHECK (naijue_erp.standard_business_ready());

REVOKE ALL ON TABLE naijue_erp.product_color_photo_config, naijue_erp.product_color_photo FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE naijue_erp.product_color_photo_config TO erp_unified27_runtime_2393dbc6db9581c2;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE naijue_erp.product_color_photo TO erp_unified27_runtime_2393dbc6db9581c2;

COMMIT;
