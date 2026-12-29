BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE TABLE IF NOT EXISTS naijue_erp.product_chatgpt_image (
  id uuid PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES naijue_erp.product(id) ON DELETE CASCADE,
  color_id uuid NOT NULL REFERENCES naijue_erp.color(id),
  image_role text NOT NULL CHECK (image_role = ANY (ARRAY['MAIN'::text, 'WHITE_BACKGROUND'::text, 'HANG_TAG'::text, 'DETAIL'::text, 'COLOR'::text])),
  display_order integer NOT NULL DEFAULT 0,
  CHECK (
    (image_role = 'MAIN' AND display_order >= 0 AND display_order < 5)
    OR (image_role = 'WHITE_BACKGROUND' AND display_order >= 0 AND display_order < 2)
    OR (image_role = 'HANG_TAG' AND display_order = 0)
    OR (image_role = 'DETAIL' AND display_order >= 0 AND display_order < 7)
    OR (image_role = 'COLOR' AND display_order = 0)
  ),
  file_path text NOT NULL CHECK (length(file_path) > 0),
  thumb_path text NOT NULL CHECK (length(thumb_path) > 0),
  mime text NOT NULL CHECK (mime = ANY (ARRAY['image/png'::text, 'image/jpeg'::text, 'image/webp'::text])),
  byte_size bigint NOT NULL CHECK (byte_size > 0 AND byte_size <= 8388608),
  uploaded_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE naijue_erp.product_chatgpt_image OWNER TO erp35_owner_20261110_r3;
CREATE UNIQUE INDEX IF NOT EXISTS product_chatgpt_image_slot_uidx
  ON naijue_erp.product_chatgpt_image (product_id, color_id, image_role, display_order);
CREATE INDEX IF NOT EXISTS product_chatgpt_image_product_color_idx
  ON naijue_erp.product_chatgpt_image (product_id, color_id, image_role, display_order ASC, created_at ASC);

ALTER TABLE naijue_erp.product_chatgpt_image ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.product_chatgpt_image;
CREATE POLICY standard_published_runtime ON naijue_erp.product_chatgpt_image
  TO erp_unified27_runtime_2393dbc6db9581c2
  USING ((SELECT naijue_erp.standard_business_ready()))
  WITH CHECK (naijue_erp.standard_business_ready());
REVOKE ALL ON TABLE naijue_erp.product_chatgpt_image FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE naijue_erp.product_chatgpt_image TO erp_unified27_runtime_2393dbc6db9581c2;

COMMIT;
