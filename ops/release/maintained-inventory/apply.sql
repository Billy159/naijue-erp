\set ON_ERROR_STOP on
-- Operator-only on the exact Runtime27/Fresh35 database. All DDL and initial
-- certification are atomic; timeout/lock failures leave the original path.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '750ms';
SET LOCAL statement_timeout = '2s';
DO $guard$
BEGIN
  IF current_setting('server_version_num')::integer / 10000 <> 17
    OR to_regrole('erp_unified27_runtime_2393dbc6db9581c2') IS NULL
    OR to_regprocedure('naijue_erp.standard_business_ready()') IS NULL
    OR to_regprocedure('naijue_erp.standard_import_record_proof(uuid)') IS NULL
    OR to_regprocedure('naijue_erp.standard_inventory_key_id(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Unrecognized inventory-maintained deployment';
  END IF;
END
$guard$;

-- Source installation/rebuild is exclusive with source writes, never with
-- ordinary reads. An atomic acquisition failure aborts instead of waiting.
LOCK TABLE naijue_erp.audit_change, naijue_erp.import_batch, naijue_erp.import_record,
  naijue_erp.inventory_balance, naijue_erp.inventory_ledger, naijue_erp.operation_receipt
  IN SHARE ROW EXCLUSIVE MODE NOWAIT;

CREATE TABLE naijue_erp.inventory_maintained_state_v1 (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  published_batch_id uuid NOT NULL
);
CREATE TABLE naijue_erp.inventory_maintained_key_v1 (
  warehouse_id uuid NOT NULL,
  sku_id uuid NOT NULL,
  balance_present boolean NOT NULL DEFAULT false,
  quantity bigint,
  version integer,
  last_operation_id uuid,
  ledger_entries bigint NOT NULL DEFAULT 0 CHECK (ledger_entries >= 0),
  proof_state text CHECK (proof_state IN ('EXPLICIT_ZERO', 'NONZERO')),
  PRIMARY KEY (warehouse_id, sku_id)
);
-- Authorizations still come from the existing service and native filtered
-- warehouse/SKU CTEs. No write role can mutate either projection directly.
REVOKE ALL ON naijue_erp.inventory_maintained_state_v1, naijue_erp.inventory_maintained_key_v1 FROM PUBLIC;
ALTER TABLE naijue_erp.inventory_maintained_state_v1 ENABLE ROW LEVEL SECURITY;
ALTER TABLE naijue_erp.inventory_maintained_key_v1 ENABLE ROW LEVEL SECURITY;
CREATE POLICY inventory_maintained_state_select_v1 ON naijue_erp.inventory_maintained_state_v1 FOR SELECT
  TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready()));
CREATE POLICY inventory_maintained_key_select_v1 ON naijue_erp.inventory_maintained_key_v1 FOR SELECT
  TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())
    AND EXISTS (SELECT 1 FROM naijue_erp.inventory_maintained_state_v1));
GRANT SELECT ON naijue_erp.inventory_maintained_state_v1, naijue_erp.inventory_maintained_key_v1
  TO erp_unified27_runtime_2393dbc6db9581c2;

-- Never re-read the other source component during an UPSERT: each source
-- maintains its own columns and therefore cannot overwrite a concurrent one.
CREATE FUNCTION naijue_erp.inventory_maintained_balance_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $balance$
BEGIN
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND
      (OLD.warehouse_id, OLD.sku_id) IS DISTINCT FROM (NEW.warehouse_id, NEW.sku_id)) THEN
    UPDATE naijue_erp.inventory_maintained_key_v1 SET balance_present=false, quantity=NULL,
      version=NULL, last_operation_id=NULL WHERE warehouse_id=OLD.warehouse_id AND sku_id=OLD.sku_id;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    INSERT INTO naijue_erp.inventory_maintained_key_v1 (warehouse_id,sku_id,balance_present,quantity,version,last_operation_id)
    VALUES (NEW.warehouse_id,NEW.sku_id,true,NEW.quantity,NEW.version,NEW.last_operation_id)
    ON CONFLICT (warehouse_id,sku_id) DO UPDATE SET balance_present=true, quantity=EXCLUDED.quantity,
      version=EXCLUDED.version, last_operation_id=EXCLUDED.last_operation_id;
  END IF;
  RETURN NULL;
END
$balance$;
CREATE FUNCTION naijue_erp.inventory_maintained_ledger_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $ledger$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.warehouse_id, OLD.sku_id) IS NOT DISTINCT FROM (NEW.warehouse_id, NEW.sku_id) THEN
    RETURN NULL;
  END IF;
  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    UPDATE naijue_erp.inventory_maintained_key_v1 SET ledger_entries=ledger_entries-1
      WHERE warehouse_id=OLD.warehouse_id AND sku_id=OLD.sku_id AND ledger_entries>0;
    IF NOT FOUND THEN
      -- Repair/migration bypassing immutability may change a key seeded before
      -- initial publication. Do not bless a projection after losing evidence.
      DELETE FROM naijue_erp.inventory_maintained_state_v1;
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    INSERT INTO naijue_erp.inventory_maintained_key_v1 AS fact (warehouse_id,sku_id,ledger_entries)
    VALUES (NEW.warehouse_id,NEW.sku_id,1)
    ON CONFLICT (warehouse_id,sku_id) DO UPDATE SET ledger_entries=fact.ledger_entries+1;
  END IF;
  RETURN NULL;
END
$ledger$;
CREATE FUNCTION naijue_erp.inventory_maintained_invalidate_v1() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $invalidate$
BEGIN
  IF TG_TABLE_NAME = 'import_record' AND TG_OP = 'INSERT' THEN
    IF NEW.target_type = 'INVENTORY_KEY' AND NEW.status = 'IMPORTED' THEN
      DELETE FROM naijue_erp.inventory_maintained_state_v1 WHERE published_batch_id=NEW.import_batch_id;
    END IF;
  ELSE
    DELETE FROM naijue_erp.inventory_maintained_state_v1;
  END IF;
  RETURN NULL;
END
$invalidate$;
REVOKE ALL ON FUNCTION naijue_erp.inventory_maintained_balance_v1(), naijue_erp.inventory_maintained_ledger_v1(),
  naijue_erp.inventory_maintained_invalidate_v1() FROM PUBLIC;

CREATE TRIGGER inventory_maintained_balance_change_v1 AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.inventory_balance
  FOR EACH ROW EXECUTE FUNCTION naijue_erp.inventory_maintained_balance_v1();
CREATE TRIGGER inventory_maintained_ledger_change_v1 AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.inventory_ledger
  FOR EACH ROW EXECUTE FUNCTION naijue_erp.inventory_maintained_ledger_v1();
CREATE TRIGGER inventory_maintained_import_key_v1 AFTER INSERT ON naijue_erp.import_record
  FOR EACH ROW WHEN (NEW.target_type='INVENTORY_KEY' AND NEW.status='IMPORTED') EXECUTE FUNCTION naijue_erp.inventory_maintained_invalidate_v1();
CREATE TRIGGER inventory_maintained_import_mutation_v1 AFTER UPDATE OR DELETE OR TRUNCATE ON naijue_erp.import_record
  FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.inventory_maintained_invalidate_v1();
CREATE TRIGGER inventory_maintained_batch_mutation_v1 AFTER UPDATE OR DELETE OR TRUNCATE ON naijue_erp.import_batch
  FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.inventory_maintained_invalidate_v1();
CREATE TRIGGER inventory_maintained_receipt_mutation_v1 AFTER UPDATE OR DELETE OR TRUNCATE ON naijue_erp.operation_receipt
  FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.inventory_maintained_invalidate_v1();
CREATE TRIGGER inventory_maintained_audit_mutation_v1 AFTER UPDATE OR DELETE OR TRUNCATE ON naijue_erp.audit_change
  FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.inventory_maintained_invalidate_v1();
CREATE TRIGGER inventory_maintained_balance_truncate_v1 AFTER TRUNCATE ON naijue_erp.inventory_balance
  FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.inventory_maintained_invalidate_v1();
CREATE TRIGGER inventory_maintained_ledger_truncate_v1 AFTER TRUNCATE ON naijue_erp.inventory_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.inventory_maintained_invalidate_v1();
COMMIT;
