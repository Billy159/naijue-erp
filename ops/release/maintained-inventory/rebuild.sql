\set ON_ERROR_STOP on
-- Explicit maintenance-window task, deliberately separate from schema install.
-- Timeout here is only for the one-time proof rebuild; never modifies runtime.
BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '750ms';
SET LOCAL statement_timeout = '15min';
LOCK TABLE naijue_erp.audit_change, naijue_erp.import_batch, naijue_erp.import_record,
  naijue_erp.inventory_balance, naijue_erp.inventory_ledger, naijue_erp.operation_receipt
  IN SHARE ROW EXCLUSIVE MODE NOWAIT;
LOCK TABLE naijue_erp.inventory_maintained_state_v1, naijue_erp.inventory_maintained_key_v1
  IN SHARE ROW EXCLUSIVE MODE NOWAIT;
DO $rebuild$
DECLARE b uuid; proof_records bigint; proved bigint;
BEGIN
  IF NOT naijue_erp.standard_business_ready() THEN
    RAISE EXCEPTION 'No published Runtime27 generation to certify';
  END IF;
  SELECT id INTO STRICT b FROM naijue_erp.import_batch
    WHERE status='IMPORTED' AND completed_at IS NOT NULL
    AND inventory_mode='CUTOFF_STOCK_BASELINE' AND mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1';

  DELETE FROM naijue_erp.inventory_maintained_state_v1;
  -- DELETE instead of TRUNCATE: an already-open REPEATABLE READ request must
  -- continue to see the previous certified generation and its rows.
  DELETE FROM naijue_erp.inventory_maintained_key_v1;
  INSERT INTO naijue_erp.inventory_maintained_key_v1 (warehouse_id,sku_id,balance_present,quantity,version,last_operation_id)
    SELECT warehouse_id,sku_id,true,quantity,version,last_operation_id FROM naijue_erp.inventory_balance;
  INSERT INTO naijue_erp.inventory_maintained_key_v1 (warehouse_id,sku_id,ledger_entries)
    SELECT warehouse_id,sku_id,count(*) FROM naijue_erp.inventory_ledger GROUP BY warehouse_id,sku_id
    ON CONFLICT (warehouse_id,sku_id) DO UPDATE SET ledger_entries=EXCLUDED.ledger_entries;
  SELECT count(*) INTO proof_records FROM naijue_erp.import_record
    WHERE import_batch_id=b AND target_type='INVENTORY_KEY' AND status='IMPORTED';
  WITH checked AS MATERIALIZED (
    SELECT s.target_id, (naijue_erp.standard_import_record_proof(s.id)->'fields') AS facts
    FROM naijue_erp.import_record s WHERE s.import_batch_id=b AND s.target_type='INVENTORY_KEY' AND s.status='IMPORTED'
  ), keyed AS MATERIALIZED (
    SELECT target_id,(facts->>'warehouse_id')::uuid AS warehouse_id,(facts->>'sku_id')::uuid AS sku_id,
      (facts->>'quantity')::bigint AS quantity FROM checked
  )
  INSERT INTO naijue_erp.inventory_maintained_key_v1 (warehouse_id,sku_id,proof_state)
    SELECT warehouse_id,sku_id,CASE WHEN quantity=0 THEN 'EXPLICIT_ZERO' ELSE 'NONZERO' END
    FROM keyed WHERE quantity IS NOT NULL AND target_id=naijue_erp.standard_inventory_key_id(warehouse_id,sku_id)
    ON CONFLICT (warehouse_id,sku_id) DO UPDATE SET proof_state=EXCLUDED.proof_state;
  GET DIAGNOSTICS proved = ROW_COUNT;
  IF proved<>proof_records THEN
    RAISE EXCEPTION 'Maintained inventory exact key proof count mismatch';
  END IF;
  INSERT INTO naijue_erp.inventory_maintained_state_v1 (published_batch_id) VALUES (b);
END
$rebuild$;
ANALYZE naijue_erp.inventory_maintained_key_v1;
COMMIT;
