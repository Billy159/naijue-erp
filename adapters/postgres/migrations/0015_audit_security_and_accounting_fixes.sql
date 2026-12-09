-- Idempotent migration: Audit security, customer credit advisory lock on finance edit,
-- scoped replenishment idempotency key, and finance_category parent is_leaf consistency.
BEGIN ISOLATION LEVEL READ COMMITTED;

-- 1. P0-01: Serialize in-place edits and party reassignments on APPROVED customer-facing
--    finance_document rows with sales_header credit-limit checks, acquiring per-customer
--    advisory locks in deterministic UUID text order to prevent deadlocks.
CREATE OR REPLACE FUNCTION naijue_erp.lock_customer_credit_on_finance_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE
  v_cid text;
  v_old_cust text := NULL;
  v_new_cust text := NULL;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'APPROVED'
      AND NEW.party_kind = 'CUSTOMER'
      AND NEW.party_id IS NOT NULL
      AND NEW.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE') THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('naijue:customer-credit:' || NEW.party_id::text, 0));
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND (OLD.status = 'APPROVED' OR NEW.status = 'APPROVED') AND (
    OLD.status IS DISTINCT FROM NEW.status
    OR OLD.doc_kind IS DISTINCT FROM NEW.doc_kind
    OR OLD.party_kind IS DISTINCT FROM NEW.party_kind
    OR OLD.party_id IS DISTINCT FROM NEW.party_id
    OR OLD.adjust_direction IS DISTINCT FROM NEW.adjust_direction
    OR OLD.total_amount IS DISTINCT FROM NEW.total_amount
    OR OLD.discount_amount IS DISTINCT FROM NEW.discount_amount
  ) THEN
    IF OLD.status = 'APPROVED'
      AND OLD.party_kind = 'CUSTOMER'
      AND OLD.party_id IS NOT NULL
      AND OLD.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE') THEN
      v_old_cust := OLD.party_id::text;
    END IF;
    IF NEW.status = 'APPROVED'
      AND NEW.party_kind = 'CUSTOMER'
      AND NEW.party_id IS NOT NULL
      AND NEW.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE') THEN
      v_new_cust := NEW.party_id::text;
    END IF;

    FOR v_cid IN
      SELECT DISTINCT cid
      FROM (VALUES (v_old_cust), (v_new_cust)) AS t(cid)
      WHERE cid IS NOT NULL
      ORDER BY cid ASC
    LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('naijue:customer-credit:' || v_cid, 0));
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;
ALTER FUNCTION naijue_erp.lock_customer_credit_on_finance_change() OWNER TO erp35_owner_20261110_r3;

DROP TRIGGER IF EXISTS trg_finance_document_customer_credit_lock ON naijue_erp.finance_document;
CREATE TRIGGER trg_finance_document_customer_credit_lock
  BEFORE INSERT OR UPDATE ON naijue_erp.finance_document
  FOR EACH ROW
  EXECUTE FUNCTION naijue_erp.lock_customer_credit_on_finance_change();

-- 2. P1-01: Heal any parent finance_category rows whose is_leaf flag remained true.
UPDATE naijue_erp.finance_category p
SET is_leaf = false
WHERE p.is_leaf = true
  AND EXISTS (SELECT 1 FROM naijue_erp.finance_category c WHERE c.parent_id = p.id);

-- 3. P2-03: Replace global replenishment_order.client_request_key uniqueness with
--    per-(hall_id, source, actor) scoped uniqueness so cross-hall / cross-source keys cannot collide.
--    Also run a one-time idempotent normalization (guarded by index existence) shifting all
--    legacy +13 min MANUAL print leases back to their real claim timestamp.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_indexes
    WHERE schemaname = 'naijue_erp'
      AND indexname = 'replenishment_order_scoped_request_key_idx'
  ) THEN
    UPDATE naijue_erp.replenishment_order
    SET print_claimed_at = print_claimed_at - interval '13 minutes'
    WHERE print_claim_source LIKE 'MANUAL:%'
      AND print_claimed_at IS NOT NULL;
  END IF;
END
$$;

ALTER TABLE naijue_erp.replenishment_order
  DROP CONSTRAINT IF EXISTS replenishment_order_client_request_key_key;
DROP INDEX IF EXISTS naijue_erp.replenishment_order_client_request_key_key;

CREATE UNIQUE INDEX IF NOT EXISTS replenishment_order_scoped_request_key_idx
  ON naijue_erp.replenishment_order (
    hall_id,
    source,
    COALESCE(created_by_account_id, '00000000-0000-0000-0000-000000000000'::uuid),
    client_request_key
  )
  WHERE client_request_key IS NOT NULL;

COMMIT;
