-- Idempotent migration: Hall cashier_mode (MALL / SELF) and allow_negative_stock policy.
BEGIN ISOLATION LEVEL READ COMMITTED;

DO $$
DECLARE
  added_cashier_mode boolean := false;
  added_allow_negative_stock boolean := false;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'naijue_erp' AND table_name = 'hall' AND column_name = 'cashier_mode'
  ) THEN
    ALTER TABLE naijue_erp.hall
      ADD COLUMN cashier_mode text NOT NULL DEFAULT 'MALL'
      CONSTRAINT hall_cashier_mode_check CHECK (cashier_mode IN ('MALL', 'SELF'));
    added_cashier_mode := true;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'naijue_erp' AND table_name = 'hall' AND column_name = 'allow_negative_stock'
  ) THEN
    ALTER TABLE naijue_erp.hall
      ADD COLUMN allow_negative_stock boolean NOT NULL DEFAULT false;
    added_allow_negative_stock := true;
  END IF;

  IF added_cashier_mode OR added_allow_negative_stock THEN
    ALTER TABLE naijue_erp.hall DISABLE TRIGGER hall_maintenance_final_consistency;
    ALTER TABLE naijue_erp.hall DISABLE TRIGGER hall_available_administrator;

    IF added_cashier_mode THEN
      UPDATE naijue_erp.hall
      SET cashier_mode = 'SELF'
      WHERE name IN (
        '金华银泰ST',
        '舟山银泰ST',
        '舟山银泰AMJ',
        '舟山普陀天地ST',
        '金华之心AMJ',
        '嵊州国商XM',
        '丁桥店XM',
        '合肥政务银泰ST'
      );
    END IF;

    IF added_allow_negative_stock THEN
      UPDATE naijue_erp.hall
      SET allow_negative_stock = true
      WHERE name = '杭州多立方';
    END IF;

    SET CONSTRAINTS ALL IMMEDIATE;
    ALTER TABLE naijue_erp.hall ENABLE TRIGGER hall_maintenance_final_consistency;
    ALTER TABLE naijue_erp.hall ENABLE TRIGGER hall_available_administrator;
  END IF;
END $$;

GRANT INSERT (cashier_mode, allow_negative_stock), UPDATE (cashier_mode, allow_negative_stock)
  ON TABLE naijue_erp.hall TO erp_unified27_runtime_2393dbc6db9581c2;

COMMIT;
