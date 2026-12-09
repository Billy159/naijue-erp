-- Idempotent migration:
-- Convert sales credit limit from a hard approval blocker into a non-blocking soft warning.
-- All roles authorized to approve sales orders can approve even when projected customer debt
-- exceeds customer.credit_limit.

BEGIN ISOLATION LEVEL READ COMMITTED;

DROP TRIGGER IF EXISTS lock_customer_credit_on_status_change ON naijue_erp.sales_header;

CREATE OR REPLACE FUNCTION naijue_erp.lock_customer_credit_on_status_change() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
AS $$
BEGIN
  -- Credit limit is now a non-blocking soft warning on sales forms; approval is allowed for all roles.
  RETURN NEW;
END;
$$;
ALTER FUNCTION naijue_erp.lock_customer_credit_on_status_change() OWNER TO erp35_owner_20261110_r3;

COMMIT;
