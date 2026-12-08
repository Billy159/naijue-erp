-- Idempotent migration: Unify document numbering to legacy monthly 4-digit format
-- (SA/AL/PS/PD/BH-YYYY-MM-NNNN) with automatic continuation after imported numbers,
-- monthly reset from 0001, and one-time renumbering of existing V2-* runtime documents.

BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE TABLE IF NOT EXISTS naijue_erp.document_number_monthly_counter (
    document_kind text NOT NULL,
    year_month text NOT NULL,
    last_seq bigint NOT NULL DEFAULT 0,
    CONSTRAINT document_number_monthly_counter_pkey PRIMARY KEY (document_kind, year_month),
    CONSTRAINT document_number_monthly_counter_kind_check CHECK (
        document_kind = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text, 'STOCKTAKE'::text, 'REPLENISHMENT'::text])
    ),
    CONSTRAINT document_number_monthly_counter_ym_check CHECK (year_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    CONSTRAINT document_number_monthly_counter_seq_check CHECK (last_seq >= 0)
);
ALTER TABLE naijue_erp.document_number_monthly_counter OWNER TO erp35_owner_20261110_r3;

ALTER TABLE naijue_erp.runtime_document_number_allocation
    ADD COLUMN IF NOT EXISTS business_date date;

CREATE OR REPLACE FUNCTION naijue_erp.next_monthly_document_number(p_kind text, p_business_date date) RETURNS text
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE
    effective_date date;
    ym text;
    prefix text;
    pattern text;
    current_seq bigint;
    seeded_seq bigint;
    candidate text;
    taken boolean;
BEGIN
    IF p_kind = 'SALES' THEN
        prefix := 'SA';
    ELSIF p_kind = 'TRANSFER' THEN
        prefix := 'AL';
    ELSIF p_kind = 'PURCHASE' THEN
        prefix := 'PS';
    ELSIF p_kind = 'STOCKTAKE' THEN
        prefix := 'PD';
    ELSIF p_kind = 'REPLENISHMENT' THEN
        prefix := 'BH';
    ELSE
        RAISE EXCEPTION 'Unknown document number family: %', p_kind USING ERRCODE = '23514';
    END IF;

    effective_date := COALESCE(p_business_date, (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date);
    ym := to_char(effective_date, 'YYYY-MM');
    pattern := '^' || prefix || '-' || ym || '-([0-9]{1,19})$';

    PERFORM pg_advisory_xact_lock(hashtextextended('monthly-doc-num:' || p_kind || ':' || ym, 0));

    SELECT last_seq INTO current_seq
      FROM naijue_erp.document_number_monthly_counter
     WHERE document_kind = p_kind AND year_month = ym
     FOR UPDATE;

    IF NOT FOUND THEN
        IF p_kind = 'SALES' THEN
            SELECT GREATEST(
                COALESCE((SELECT MAX(substring(number FROM pattern)::bigint) FROM naijue_erp.sales_header WHERE number ~ pattern AND substring(number FROM pattern)::numeric <= 9223372036854775806), 0),
                COALESCE((SELECT MAX(substring(number FROM pattern)::bigint) FROM naijue_erp.runtime_document_number_allocation WHERE document_kind = 'SALES' AND number ~ pattern AND substring(number FROM pattern)::numeric <= 9223372036854775806), 0)
            ) INTO seeded_seq;
        ELSIF p_kind = 'TRANSFER' THEN
            SELECT GREATEST(
                COALESCE((SELECT MAX(substring(number FROM pattern)::bigint) FROM naijue_erp.transfer_header WHERE number ~ pattern AND substring(number FROM pattern)::numeric <= 9223372036854775806), 0),
                COALESCE((SELECT MAX(substring(number FROM pattern)::bigint) FROM naijue_erp.runtime_document_number_allocation WHERE document_kind = 'TRANSFER' AND number ~ pattern AND substring(number FROM pattern)::numeric <= 9223372036854775806), 0)
            ) INTO seeded_seq;
        ELSIF p_kind = 'PURCHASE' THEN
            SELECT GREATEST(
                COALESCE((SELECT MAX(substring(number FROM pattern)::bigint) FROM naijue_erp.purchase_header WHERE number ~ pattern AND substring(number FROM pattern)::numeric <= 9223372036854775806), 0),
                COALESCE((SELECT MAX(substring(number FROM pattern)::bigint) FROM naijue_erp.runtime_document_number_allocation WHERE document_kind = 'PURCHASE' AND number ~ pattern AND substring(number FROM pattern)::numeric <= 9223372036854775806), 0)
            ) INTO seeded_seq;
        ELSIF p_kind = 'STOCKTAKE' THEN
            SELECT COALESCE(MAX(substring(number FROM pattern)::bigint), 0)
              INTO seeded_seq
              FROM naijue_erp.stocktake_header
             WHERE number ~ pattern AND substring(number FROM pattern)::numeric <= 9223372036854775806;
        ELSE
            SELECT COALESCE(MAX(substring(number FROM pattern)::bigint), 0)
              INTO seeded_seq
              FROM naijue_erp.replenishment_order
             WHERE number ~ pattern AND substring(number FROM pattern)::numeric <= 9223372036854775806;
        END IF;

        current_seq := COALESCE(seeded_seq, 0);
        INSERT INTO naijue_erp.document_number_monthly_counter (document_kind, year_month, last_seq)
        VALUES (p_kind, ym, current_seq);
    END IF;

    LOOP
        IF current_seq >= 9223372036854775807 THEN
            current_seq := 1;
        ELSE
            current_seq := current_seq + 1;
        END IF;
        candidate := prefix || '-' || ym || '-' || lpad(current_seq::text, greatest(4, length(current_seq::text)), '0');

        IF p_kind = 'SALES' THEN
            taken := EXISTS(SELECT 1 FROM naijue_erp.runtime_document_number_allocation WHERE number = candidate)
                  OR EXISTS(SELECT 1 FROM naijue_erp.sales_header WHERE number = candidate);
        ELSIF p_kind = 'TRANSFER' THEN
            taken := EXISTS(SELECT 1 FROM naijue_erp.runtime_document_number_allocation WHERE number = candidate)
                  OR EXISTS(SELECT 1 FROM naijue_erp.transfer_header WHERE number = candidate);
        ELSIF p_kind = 'PURCHASE' THEN
            taken := EXISTS(SELECT 1 FROM naijue_erp.runtime_document_number_allocation WHERE number = candidate)
                  OR EXISTS(SELECT 1 FROM naijue_erp.purchase_header WHERE number = candidate);
        ELSIF p_kind = 'STOCKTAKE' THEN
            taken := EXISTS(SELECT 1 FROM naijue_erp.stocktake_header WHERE number = candidate);
        ELSE
            taken := EXISTS(SELECT 1 FROM naijue_erp.replenishment_order WHERE number = candidate);
        END IF;

        EXIT WHEN NOT taken;
    END LOOP;

    UPDATE naijue_erp.document_number_monthly_counter
       SET last_seq = current_seq
     WHERE document_kind = p_kind AND year_month = ym;

    RETURN candidate;
END $$;
ALTER FUNCTION naijue_erp.next_monthly_document_number(text, date) OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.assign_runtime_document_number() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE
    identity_row record;
    hall_normal boolean;
    effective_date date;
BEGIN
    IF NEW.number IS NOT NULL OR NEW.allocated_at IS DISTINCT FROM transaction_timestamp()
        OR NEW.document_kind NOT IN ('SALES', 'TRANSFER', 'PURCHASE') THEN
        RAISE EXCEPTION 'Document number must be assigned by the database' USING ERRCODE = '23514';
    END IF;
    SELECT a.login_enabled, s.role, s.employment_status, s.hall_id INTO STRICT identity_row
      FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id = a.staff_id
     WHERE a.id = NEW.actor_account_id FOR SHARE OF a, s;
    IF NOT identity_row.login_enabled OR identity_row.employment_status <> '在职'
        OR identity_row.role NOT IN ('ADMIN', 'WAREHOUSE', 'SALESPERSON')
        OR (identity_row.role = 'SALESPERSON' AND (identity_row.hall_id IS NULL OR NEW.document_kind = 'PURCHASE')) THEN
        RAISE EXCEPTION 'Current account cannot allocate a document number' USING ERRCODE = '23514';
    END IF;
    IF identity_row.hall_id IS NOT NULL THEN
        SELECT enabled INTO STRICT hall_normal FROM naijue_erp.hall WHERE id = identity_row.hall_id FOR SHARE;
        IF NOT hall_normal THEN RAISE EXCEPTION 'Current hall unavailable' USING ERRCODE = '23514'; END IF;
    END IF;
    IF (NEW.document_kind = 'SALES' AND EXISTS(SELECT 1 FROM naijue_erp.sales_header WHERE id = NEW.document_id))
        OR (NEW.document_kind = 'TRANSFER' AND EXISTS(SELECT 1 FROM naijue_erp.transfer_header WHERE id = NEW.document_id))
        OR (NEW.document_kind = 'PURCHASE' AND EXISTS(SELECT 1 FROM naijue_erp.purchase_header WHERE id = NEW.document_id)) THEN
        RAISE EXCEPTION 'Cannot adopt an existing document into a new allocation' USING ERRCODE = '23514';
    END IF;

    effective_date := COALESCE(NEW.business_date, (transaction_timestamp() AT TIME ZONE 'Asia/Shanghai')::date);
    NEW.business_date := effective_date;
    NEW.number := naijue_erp.next_monthly_document_number(NEW.document_kind, effective_date);
    RETURN NEW;
END $$;
ALTER FUNCTION naijue_erp.assign_runtime_document_number() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.guard_runtime_document_number() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE kind text;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.number IS DISTINCT FROM OLD.number THEN
      RAISE EXCEPTION 'A saved document number is immutable' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.stock_basis<>'RUNTIME_LEDGER' THEN RETURN NEW; END IF;
  kind:=CASE TG_TABLE_NAME WHEN 'sales_header' THEN 'SALES' WHEN 'transfer_header' THEN 'TRANSFER' WHEN 'purchase_header' THEN 'PURCHASE' END;
  IF kind IS NULL OR NOT EXISTS(SELECT 1 FROM naijue_erp.runtime_document_number_allocation a
    WHERE a.document_kind=kind AND a.document_id=NEW.id AND a.number=NEW.number AND a.actor_account_id=NEW.created_by_account_id
      AND (a.business_date IS NULL OR to_char(a.business_date, 'YYYY-MM') = to_char(NEW.business_date, 'YYYY-MM'))) THEN
    RAISE EXCEPTION 'New runtime document requires its original database allocation' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION naijue_erp.guard_runtime_document_number() OWNER TO erp35_owner_20261110_r3;

ALTER TABLE naijue_erp.document_number_monthly_counter ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.document_number_monthly_counter;
CREATE POLICY standard_published_runtime ON naijue_erp.document_number_monthly_counter
    TO erp_unified27_runtime_2393dbc6db9581c2
    USING ((SELECT naijue_erp.standard_business_ready() AS standard_business_ready))
    WITH CHECK (naijue_erp.standard_business_ready());

REVOKE ALL ON TABLE naijue_erp.document_number_monthly_counter FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE naijue_erp.document_number_monthly_counter TO erp_unified27_runtime_2393dbc6db9581c2;
REVOKE ALL ON FUNCTION naijue_erp.next_monthly_document_number(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.next_monthly_document_number(text, date) TO erp_unified27_runtime_2393dbc6db9581c2;

COMMIT;

-- Run one-time renumbering in a separate transaction so header tables are locked
-- before runtime_document_number_allocation, matching runtime SAVE lock ordering.
BEGIN ISOLATION LEVEL READ COMMITTED;

-- Idempotent one-time renumbering of already-saved V2-* RUNTIME_LEDGER documents into legacy monthly format.
-- Strictly excludes CUTOFF_HISTORY imported documents and unclaimed in-flight reservations.
DO $$
DECLARE
    rec record;
    new_num text;
    has_v2 boolean;
BEGIN
    SELECT EXISTS(SELECT 1 FROM naijue_erp.sales_header h JOIN naijue_erp.runtime_document_number_allocation a ON a.document_kind = 'SALES' AND a.document_id = h.id WHERE h.stock_basis = 'RUNTIME_LEDGER' AND h.number LIKE 'V2-XS-%')
        OR EXISTS(SELECT 1 FROM naijue_erp.transfer_header h JOIN naijue_erp.runtime_document_number_allocation a ON a.document_kind = 'TRANSFER' AND a.document_id = h.id WHERE h.stock_basis = 'RUNTIME_LEDGER' AND h.number LIKE 'V2-DB-%')
        OR EXISTS(SELECT 1 FROM naijue_erp.purchase_header h JOIN naijue_erp.runtime_document_number_allocation a ON a.document_kind = 'PURCHASE' AND a.document_id = h.id WHERE h.stock_basis = 'RUNTIME_LEDGER' AND h.number LIKE 'V2-JH-%')
      INTO has_v2;

    IF NOT has_v2 THEN
        RETURN;
    END IF;

    ALTER TABLE naijue_erp.sales_header DISABLE TRIGGER USER;
    ALTER TABLE naijue_erp.transfer_header DISABLE TRIGGER USER;
    ALTER TABLE naijue_erp.purchase_header DISABLE TRIGGER USER;
    ALTER TABLE naijue_erp.runtime_document_number_allocation DISABLE TRIGGER USER;

    FOR rec IN
        SELECT h.id, h.business_date, h.number
          FROM naijue_erp.sales_header h
          JOIN naijue_erp.runtime_document_number_allocation a
            ON a.document_kind = 'SALES' AND a.document_id = h.id
         WHERE h.stock_basis = 'RUNTIME_LEDGER' AND h.number LIKE 'V2-XS-%'
         ORDER BY h.created_at ASC, h.number ASC
    LOOP
        new_num := naijue_erp.next_monthly_document_number('SALES', rec.business_date);
        UPDATE naijue_erp.sales_header SET number = new_num WHERE id = rec.id;
        UPDATE naijue_erp.runtime_document_number_allocation
           SET number = new_num, business_date = COALESCE(business_date, rec.business_date)
         WHERE document_kind = 'SALES' AND document_id = rec.id;
    END LOOP;

    FOR rec IN
        SELECT h.id, h.business_date, h.number
          FROM naijue_erp.transfer_header h
          JOIN naijue_erp.runtime_document_number_allocation a
            ON a.document_kind = 'TRANSFER' AND a.document_id = h.id
         WHERE h.stock_basis = 'RUNTIME_LEDGER' AND h.number LIKE 'V2-DB-%'
         ORDER BY h.created_at ASC, h.number ASC
    LOOP
        new_num := naijue_erp.next_monthly_document_number('TRANSFER', rec.business_date);
        UPDATE naijue_erp.transfer_header SET number = new_num WHERE id = rec.id;
        UPDATE naijue_erp.runtime_document_number_allocation
           SET number = new_num, business_date = COALESCE(business_date, rec.business_date)
         WHERE document_kind = 'TRANSFER' AND document_id = rec.id;
    END LOOP;

    FOR rec IN
        SELECT h.id, h.business_date, h.number
          FROM naijue_erp.purchase_header h
          JOIN naijue_erp.runtime_document_number_allocation a
            ON a.document_kind = 'PURCHASE' AND a.document_id = h.id
         WHERE h.stock_basis = 'RUNTIME_LEDGER' AND h.number LIKE 'V2-JH-%'
         ORDER BY h.created_at ASC, h.number ASC
    LOOP
        new_num := naijue_erp.next_monthly_document_number('PURCHASE', rec.business_date);
        UPDATE naijue_erp.purchase_header SET number = new_num WHERE id = rec.id;
        UPDATE naijue_erp.runtime_document_number_allocation
           SET number = new_num, business_date = COALESCE(business_date, rec.business_date)
         WHERE document_kind = 'PURCHASE' AND document_id = rec.id;
    END LOOP;

    ALTER TABLE naijue_erp.sales_header ENABLE TRIGGER USER;
    ALTER TABLE naijue_erp.transfer_header ENABLE TRIGGER USER;
    ALTER TABLE naijue_erp.purchase_header ENABLE TRIGGER USER;
    ALTER TABLE naijue_erp.runtime_document_number_allocation ENABLE TRIGGER USER;
END $$;

COMMIT;
