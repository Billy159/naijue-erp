BEGIN ISOLATION LEVEL READ COMMITTED;

-- 0047 used an anonymous slot CHECK. Match the column even if PostgreSQL
-- assigned a different constraint name, including on a repeat deployment.
DO $$
DECLARE
  slot_check name;
BEGIN
  FOR slot_check IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.conrelid = 'naijue_erp.product_chatgpt_image'::regclass
      AND c.contype = 'c' AND a.attname = 'display_order'
  LOOP
    EXECUTE format('ALTER TABLE naijue_erp.product_chatgpt_image DROP CONSTRAINT %I', slot_check);
  END LOOP;
END $$;

ALTER TABLE naijue_erp.product_chatgpt_image
  ADD CONSTRAINT product_chatgpt_image_slot_order_check CHECK (
    (image_role = 'MAIN' AND display_order >= 0 AND display_order < 6)
    OR (image_role = 'WHITE_BACKGROUND' AND display_order >= 0 AND display_order < 2)
    OR (image_role = 'HANG_TAG' AND display_order = 0)
    OR (image_role = 'DETAIL' AND display_order >= 0 AND display_order < 8)
    OR (image_role = 'COLOR' AND display_order = 0)
  );

COMMIT;
