-- Idempotent migration:
-- 1. Align lock_customer_credit_on_status_change() customer balance calculation with
--    finance_opening_party + APPROVED sales_header + APPROVED finance_document
--    (matching finance-query-reader PARTY_MOVEMENTS_CTE).
-- 2. Add index on sales_header(customer_id, status, business_date DESC) for fast
--    per-customer historical product deal-price lookups.

BEGIN;

CREATE INDEX IF NOT EXISTS idx_sales_header_customer_status_date
  ON naijue_erp.sales_header (customer_id, status, business_date DESC, created_at DESC)
  WHERE status = 'APPROVED';

CREATE OR REPLACE FUNCTION naijue_erp.lock_customer_credit_on_status_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE
  v_credit_limit numeric(18,2);
  v_existing_balance numeric;
  v_this_settled numeric;
  v_this_unpaid numeric;
  v_projected_debt numeric;
BEGIN
  IF (OLD.status = 'APPROVED' OR NEW.status = 'APPROVED')
    AND OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:customer-credit:' || NEW.customer_id::text, 0));
    SELECT c.credit_limit INTO v_credit_limit FROM naijue_erp.customer c WHERE c.id = NEW.customer_id;
    IF v_credit_limit IS NOT NULL THEN
      SELECT COALESCE(SUM(CASE ss.direction WHEN 'RECEIVE' THEN ss.amount ELSE -ss.amount END), 0)
        INTO v_this_settled
        FROM naijue_erp.sales_settlement ss
        WHERE ss.sales_id = NEW.id;
      v_this_unpaid := NEW.net_due - v_this_settled;
      IF (NEW.stock_basis = 'RUNTIME_LEDGER' AND NEW.status = 'APPROVED' AND v_this_unpaid > 0)
        OR (OLD.status = 'APPROVED' AND NEW.status <> 'APPROVED' AND v_this_unpaid < 0) THEN
        SELECT
          COALESCE((
            SELECT SUM(op.net_receivable)
            FROM naijue_erp.finance_opening_party op
            WHERE op.party_kind = 'CUSTOMER' AND op.party_id = NEW.customer_id
          ), 0)
          + COALESCE((
            SELECT SUM(sh.net_due - COALESCE((
              SELECT SUM(CASE ss.direction WHEN 'RECEIVE' THEN ss.amount ELSE -ss.amount END)
              FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = sh.id
            ), 0))
            FROM naijue_erp.sales_header sh
            WHERE sh.customer_id = NEW.customer_id
              AND sh.id <> NEW.id
              AND sh.status = 'APPROVED'
          ), 0)
          + COALESCE((
            SELECT SUM(
              CASE d.doc_kind
                WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount)
                WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
                WHEN 'PARTY_ADJUST' THEN CASE
                  WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount
                  ELSE -d.total_amount
                END
                WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((
                  SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id
                ), 0))
                ELSE 0
              END
            )
            FROM naijue_erp.finance_document d
            WHERE d.status = 'APPROVED'
              AND d.party_kind = 'CUSTOMER'
              AND d.party_id = NEW.customer_id
              AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
          ), 0)
        INTO v_existing_balance;
        v_projected_debt := CASE WHEN NEW.status = 'APPROVED' THEN v_existing_balance + v_this_unpaid ELSE v_existing_balance END;
        IF v_projected_debt > v_credit_limit THEN
          RAISE EXCEPTION 'SALES_CREDIT_LIMIT_EXCEEDED'
            USING ERRCODE = '23514',
                  DETAIL = 'existing=' || trunc((v_existing_balance * 100)::numeric)::text
                    || ',unpaid=' || trunc(((CASE WHEN NEW.status = 'APPROVED' THEN v_this_unpaid ELSE 0 END) * 100)::numeric)::text
                    || ',limit=' || trunc((v_credit_limit * 100)::numeric)::text;
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION naijue_erp.lock_customer_credit_on_status_change() OWNER TO erp35_owner_20261110_r3;

-- Serialize customer-facing finance_document status transitions with sales_header credit checks
-- using the exact same per-customer advisory lock key.
CREATE OR REPLACE FUNCTION naijue_erp.lock_customer_credit_on_finance_change() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
BEGIN
  IF NEW.party_kind = 'CUSTOMER'
    AND NEW.party_id IS NOT NULL
    AND NEW.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
    AND (
      (TG_OP = 'INSERT' AND NEW.status = 'APPROVED')
      OR (TG_OP = 'UPDATE' AND (OLD.status = 'APPROVED' OR NEW.status = 'APPROVED') AND OLD.status IS DISTINCT FROM NEW.status)
    ) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:customer-credit:' || NEW.party_id::text, 0));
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

COMMIT;
