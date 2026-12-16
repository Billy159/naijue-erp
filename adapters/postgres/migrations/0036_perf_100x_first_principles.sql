-- Idempotent 100x first-principles performance migration:
-- 1. O(1) singleton publication_ready_state + cached plpgsql standard_business_ready() (2.88ms/949 buffers -> 0.015ms/1 buffer across 73 RLS policies)
-- 2. Partial covering indexes for import_publish receipt lookup and latest approved purchase dates
BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE INDEX IF NOT EXISTS idx_operation_receipt_import_publish
  ON naijue_erp.operation_receipt (target_id)
  WHERE target_type = 'IMPORT' AND action = 'IMPORT_PUBLISH' AND status = 'COMMITTED';

CREATE INDEX IF NOT EXISTS idx_purchase_header_approved_purchase_date
  ON naijue_erp.purchase_header (id, business_date DESC)
  WHERE status = 'APPROVED' AND business_type = 'PURCHASE';

CREATE INDEX IF NOT EXISTS idx_purchase_line_current_sku_purchase
  ON naijue_erp.purchase_line (sku_id, purchase_id)
  WHERE is_current = true;

CREATE TABLE IF NOT EXISTS naijue_erp.publication_ready_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  is_ready boolean NOT NULL
);

CREATE OR REPLACE FUNCTION naijue_erp.compute_standard_business_ready_truth() RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1
    FROM naijue_erp.import_batch baseline
    JOIN naijue_erp.operation_receipt r
      ON r.result_data->>'baselineBatchId' = baseline.id::text
     AND r.target_type = 'IMPORT'
     AND r.action = 'IMPORT_PUBLISH'
     AND r.result_data->>'profile' = 'STANDARD_IMPORT_SQL_V1'
     AND r.result_data->>'phase' = 'DOCUMENT_PUBLISH'
    JOIN naijue_erp.import_batch documents ON documents.id = r.target_id
    WHERE baseline.mapping_version = 'STANDARD_INITIAL_EXPLICIT_KEYS_V1'
      AND baseline.inventory_mode = 'CUTOFF_STOCK_BASELINE'
      AND baseline.status = 'IMPORTED'
      AND documents.inventory_mode = 'DOCUMENT_CONVERSION'
      AND documents.mapping_version = 'DOCUMENT_CONVERSION_V1'
      AND documents.status = 'IMPORTED'
      AND documents.source_hash = baseline.source_hash
      AND documents.source_name = baseline.source_name
      AND documents.cutoff_at = baseline.cutoff_at
      AND r.result_data->>'packageManifestSha256' = baseline.source_hash
      AND r.status = 'COMMITTED'
  );
END; $$;

CREATE OR REPLACE FUNCTION naijue_erp.sync_publication_ready_state() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp' AS $$
BEGIN
  INSERT INTO naijue_erp.publication_ready_state (singleton, is_ready)
  VALUES (true, naijue_erp.compute_standard_business_ready_truth())
  ON CONFLICT (singleton) DO UPDATE SET is_ready = EXCLUDED.is_ready;
  RETURN NULL;
END; $$;

DROP TRIGGER IF EXISTS trg_sync_publication_ready_state ON naijue_erp.import_batch;
CREATE TRIGGER trg_sync_publication_ready_state
  AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON naijue_erp.import_batch
  FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.sync_publication_ready_state();
ALTER TABLE naijue_erp.import_batch ENABLE ALWAYS TRIGGER trg_sync_publication_ready_state;

DROP TRIGGER IF EXISTS trg_sync_publication_ready_ins_upd ON naijue_erp.operation_receipt;
DROP TRIGGER IF EXISTS trg_sync_publication_ready_ins ON naijue_erp.operation_receipt;
CREATE TRIGGER trg_sync_publication_ready_ins
  AFTER INSERT ON naijue_erp.operation_receipt
  FOR EACH ROW WHEN (NEW.target_type = 'IMPORT' AND NEW.action = 'IMPORT_PUBLISH')
  EXECUTE FUNCTION naijue_erp.sync_publication_ready_state();
ALTER TABLE naijue_erp.operation_receipt ENABLE ALWAYS TRIGGER trg_sync_publication_ready_ins;

DROP TRIGGER IF EXISTS trg_sync_publication_ready_upd ON naijue_erp.operation_receipt;
CREATE TRIGGER trg_sync_publication_ready_upd
  AFTER UPDATE ON naijue_erp.operation_receipt
  FOR EACH ROW WHEN ((NEW.target_type = 'IMPORT' AND NEW.action = 'IMPORT_PUBLISH') OR (OLD.target_type = 'IMPORT' AND OLD.action = 'IMPORT_PUBLISH'))
  EXECUTE FUNCTION naijue_erp.sync_publication_ready_state();
ALTER TABLE naijue_erp.operation_receipt ENABLE ALWAYS TRIGGER trg_sync_publication_ready_upd;

DROP TRIGGER IF EXISTS trg_sync_publication_ready_del_trunc ON naijue_erp.operation_receipt;
CREATE TRIGGER trg_sync_publication_ready_del_trunc
  AFTER DELETE OR TRUNCATE ON naijue_erp.operation_receipt
  FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.sync_publication_ready_state();
ALTER TABLE naijue_erp.operation_receipt ENABLE ALWAYS TRIGGER trg_sync_publication_ready_del_trunc;

INSERT INTO naijue_erp.publication_ready_state (singleton, is_ready)
VALUES (true, naijue_erp.compute_standard_business_ready_truth())
ON CONFLICT (singleton) DO UPDATE SET is_ready = EXCLUDED.is_ready;

CREATE OR REPLACE FUNCTION naijue_erp.standard_business_ready() RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE v_ready boolean;
BEGIN
  SELECT s.is_ready INTO v_ready FROM naijue_erp.publication_ready_state s WHERE s.singleton;
  IF v_ready THEN RETURN true; END IF;
  RETURN naijue_erp.compute_standard_business_ready_truth();
END; $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'erp35_owner_20261110_r3') THEN
    ALTER TABLE naijue_erp.publication_ready_state OWNER TO erp35_owner_20261110_r3;
    ALTER FUNCTION naijue_erp.compute_standard_business_ready_truth() OWNER TO erp35_owner_20261110_r3;
    ALTER FUNCTION naijue_erp.sync_publication_ready_state() OWNER TO erp35_owner_20261110_r3;
    ALTER FUNCTION naijue_erp.standard_business_ready() OWNER TO erp35_owner_20261110_r3;
  END IF;
  ALTER TABLE naijue_erp.publication_ready_state ENABLE ROW LEVEL SECURITY;
  ALTER TABLE naijue_erp.publication_ready_state NO FORCE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE naijue_erp.publication_ready_state FROM PUBLIC;
  REVOKE ALL ON FUNCTION naijue_erp.compute_standard_business_ready_truth() FROM PUBLIC;
  REVOKE ALL ON FUNCTION naijue_erp.sync_publication_ready_state() FROM PUBLIC;
  REVOKE ALL ON FUNCTION naijue_erp.standard_business_ready() FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'erp_unified27_runtime_2393dbc6db9581c2') THEN
    REVOKE ALL ON TABLE naijue_erp.publication_ready_state FROM erp_unified27_runtime_2393dbc6db9581c2;
    GRANT ALL ON FUNCTION naijue_erp.standard_business_ready() TO erp_unified27_runtime_2393dbc6db9581c2;
  END IF;
END $$;

COMMIT;
