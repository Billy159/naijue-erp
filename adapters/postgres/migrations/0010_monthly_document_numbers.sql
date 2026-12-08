-- Idempotent migration: Unify document numbering to legacy monthly 4-digit format
-- (SA/AL/PS/PD/BH-YYYY-MM-NNNN) with automatic continuation after imported numbers
-- and monthly reset from 0001.

-- Step 1: Ensure monthly counter table and its RLS/grants exist (single table scope).
BEGIN ISOLATION LEVEL READ COMMITTED;

DO $$
BEGIN
    IF to_regclass('naijue_erp.document_number_monthly_counter') IS NULL THEN
        CREATE TABLE naijue_erp.document_number_monthly_counter (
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
        ALTER TABLE naijue_erp.document_number_monthly_counter ENABLE ROW LEVEL SECURITY;
        CREATE POLICY standard_published_runtime ON naijue_erp.document_number_monthly_counter
            TO erp_unified27_runtime_2393dbc6db9581c2
            USING ((SELECT naijue_erp.standard_business_ready() AS standard_business_ready))
            WITH CHECK (naijue_erp.standard_business_ready());
        REVOKE ALL ON TABLE naijue_erp.document_number_monthly_counter FROM PUBLIC;
        GRANT SELECT, INSERT, UPDATE ON TABLE naijue_erp.document_number_monthly_counter TO erp_unified27_runtime_2393dbc6db9581c2;
    END IF;
END $$;

COMMIT;

-- Step 2: Ensure allocation table has business_date column (no lock when already present).
BEGIN ISOLATION LEVEL READ COMMITTED;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'naijue_erp'
           AND table_name = 'runtime_document_number_allocation'
           AND column_name = 'business_date'
    ) THEN
        ALTER TABLE naijue_erp.runtime_document_number_allocation ADD COLUMN business_date date;
    END IF;
END $$;

COMMIT;

-- Step 3: Ensure function owner can read stocktake_header and replenishment_order under RLS.
BEGIN ISOLATION LEVEL READ COMMITTED;

GRANT SELECT ON TABLE naijue_erp.stocktake_header, naijue_erp.replenishment_order TO erp35_owner_20261110_r3;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE schemaname = 'naijue_erp' AND tablename = 'stocktake_header' AND policyname = 'monthly_number_owner_read'
    ) THEN
        CREATE POLICY monthly_number_owner_read ON naijue_erp.stocktake_header FOR SELECT TO erp35_owner_20261110_r3 USING (true);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
         WHERE schemaname = 'naijue_erp' AND tablename = 'replenishment_order' AND policyname = 'monthly_number_owner_read'
    ) THEN
        CREATE POLICY monthly_number_owner_read ON naijue_erp.replenishment_order FOR SELECT TO erp35_owner_20261110_r3 USING (true);
    END IF;
END $$;

COMMIT;

-- Step 4: Install import-sync guard trigger (no table DDL locks).
BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE OR REPLACE FUNCTION naijue_erp.guard_runtime_document_number() RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE
  kind text;
  prefix text;
  matched text[];
  imported_ym text;
  imported_num numeric;
  imported_seq bigint;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.number IS DISTINCT FROM OLD.number THEN
      RAISE EXCEPTION 'A saved document number is immutable' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  kind:=CASE TG_TABLE_NAME WHEN 'sales_header' THEN 'SALES' WHEN 'transfer_header' THEN 'TRANSFER' WHEN 'purchase_header' THEN 'PURCHASE' END;
  IF NEW.stock_basis<>'RUNTIME_LEDGER' THEN
    IF kind IS NOT NULL THEN
      IF kind = 'PURCHASE' THEN
        PERFORM pg_advisory_xact_lock_shared(hashtextextended('naijue:inventory-cutoff', 0));
      END IF;
      prefix:=CASE kind WHEN 'SALES' THEN 'SA' WHEN 'TRANSFER' THEN 'AL' ELSE 'PS' END;
      matched:=regexp_match(NEW.number, '^' || prefix || '-([0-9]{4}-(?:0[1-9]|1[0-2]))-([0-9]+)$');
      IF matched IS NOT NULL THEN
        imported_ym:=matched[1];
        imported_num:=matched[2]::numeric;
        imported_seq:=CASE WHEN imported_num >= 9223372036854775807 THEN 9223372036854775807 ELSE imported_num::bigint END;
        PERFORM pg_advisory_xact_lock(hashtextextended('monthly-doc-num:' || kind || ':' || imported_ym, 0));
      END IF;
    END IF;
    IF kind IS NOT NULL AND (
      EXISTS(SELECT 1 FROM naijue_erp.runtime_document_number_allocation a WHERE a.document_kind=kind AND a.number=NEW.number)
      OR (kind='SALES' AND EXISTS(SELECT 1 FROM naijue_erp.sales_header WHERE stock_basis='RUNTIME_LEDGER' AND number=NEW.number))
      OR (kind='TRANSFER' AND EXISTS(SELECT 1 FROM naijue_erp.transfer_header WHERE stock_basis='RUNTIME_LEDGER' AND number=NEW.number))
      OR (kind='PURCHASE' AND EXISTS(SELECT 1 FROM naijue_erp.purchase_header WHERE stock_basis='RUNTIME_LEDGER' AND number=NEW.number))
    ) THEN
      RAISE EXCEPTION 'Imported document number conflicts with an allocated runtime document' USING ERRCODE='23505';
    END IF;
    IF kind IS NOT NULL AND matched IS NOT NULL THEN
      UPDATE naijue_erp.document_number_monthly_counter
         SET last_seq = GREATEST(last_seq, imported_seq)
       WHERE document_kind = kind AND year_month = imported_ym;
    END IF;
    RETURN NEW;
  END IF;
  IF kind IS NULL OR NOT EXISTS(SELECT 1 FROM naijue_erp.runtime_document_number_allocation a
    WHERE a.document_kind=kind AND a.document_id=NEW.id AND a.number=NEW.number AND a.actor_account_id=NEW.created_by_account_id
      AND (a.business_date IS NULL OR to_char(a.business_date, 'YYYY-MM') = to_char(NEW.business_date, 'YYYY-MM'))) THEN
    RAISE EXCEPTION 'New runtime document requires its original database allocation' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION naijue_erp.guard_runtime_document_number() OWNER TO erp35_owner_20261110_r3;

COMMIT;

-- Step 5: Reconcile any existing counters without holding DDL table locks,
-- then atomically publish the O(1) allocator and assignment trigger in the same transaction.
BEGIN ISOLATION LEVEL READ COMMITTED;

DO $$
DECLARE
    rec record;
    prefix text;
    pattern text;
    max_num numeric;
    max_seq bigint;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:inventory-cutoff', 0));
    FOR rec IN
        SELECT document_kind, year_month
          FROM naijue_erp.document_number_monthly_counter
         ORDER BY document_kind, year_month
    LOOP
        prefix := CASE rec.document_kind
            WHEN 'SALES' THEN 'SA'
            WHEN 'TRANSFER' THEN 'AL'
            WHEN 'PURCHASE' THEN 'PS'
            WHEN 'STOCKTAKE' THEN 'PD'
            ELSE 'BH'
        END;
        pattern := '^' || prefix || '-' || rec.year_month || '-([0-9]+)$';
        PERFORM pg_advisory_xact_lock(hashtextextended('monthly-doc-num:' || rec.document_kind || ':' || rec.year_month, 0));
        IF rec.document_kind = 'SALES' THEN
            SELECT GREATEST(
                COALESCE((SELECT MAX(substring(number FROM pattern)::numeric) FROM naijue_erp.sales_header WHERE number ~ pattern), 0),
                COALESCE((SELECT MAX(substring(number FROM pattern)::numeric) FROM naijue_erp.runtime_document_number_allocation WHERE document_kind = 'SALES' AND number ~ pattern), 0)
            ) INTO max_num;
        ELSIF rec.document_kind = 'TRANSFER' THEN
            SELECT GREATEST(
                COALESCE((SELECT MAX(substring(number FROM pattern)::numeric) FROM naijue_erp.transfer_header WHERE number ~ pattern), 0),
                COALESCE((SELECT MAX(substring(number FROM pattern)::numeric) FROM naijue_erp.runtime_document_number_allocation WHERE document_kind = 'TRANSFER' AND number ~ pattern), 0)
            ) INTO max_num;
        ELSIF rec.document_kind = 'PURCHASE' THEN
            SELECT GREATEST(
                COALESCE((SELECT MAX(substring(number FROM pattern)::numeric) FROM naijue_erp.purchase_header WHERE number ~ pattern), 0),
                COALESCE((SELECT MAX(substring(number FROM pattern)::numeric) FROM naijue_erp.runtime_document_number_allocation WHERE document_kind = 'PURCHASE' AND number ~ pattern), 0)
            ) INTO max_num;
        ELSIF rec.document_kind = 'STOCKTAKE' THEN
            SELECT COALESCE(MAX(substring(number FROM pattern)::numeric), 0) INTO max_num
              FROM naijue_erp.stocktake_header WHERE number ~ pattern;
        ELSE
            SELECT COALESCE(MAX(substring(number FROM pattern)::numeric), 0) INTO max_num
              FROM naijue_erp.replenishment_order WHERE number ~ pattern;
        END IF;
        max_seq := CASE WHEN COALESCE(max_num, 0) >= 9223372036854775807 THEN 9223372036854775807 ELSE COALESCE(max_num, 0)::bigint END;
        UPDATE naijue_erp.document_number_monthly_counter
           SET last_seq = GREATEST(last_seq, max_seq)
         WHERE document_kind = rec.document_kind AND year_month = rec.year_month;
    END LOOP;
END $$;

CREATE OR REPLACE FUNCTION naijue_erp.next_monthly_document_number(p_kind text, p_business_date date) RETURNS text
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE
    effective_date date;
    ym text;
    prefix text;
    pattern text;
    current_seq bigint;
    seeded_num numeric;
    candidate text;
    taken boolean;
BEGIN
    IF NOT naijue_erp.standard_business_ready() THEN
        RAISE EXCEPTION 'Standard published runtime is not ready' USING ERRCODE = '42501';
    END IF;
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
    pattern := '^' || prefix || '-' || ym || '-([0-9]+)$';

    IF p_kind IN ('SALES', 'TRANSFER', 'PURCHASE') THEN
        PERFORM pg_advisory_xact_lock_shared(hashtextextended('naijue:inventory-cutoff', 0));
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('monthly-doc-num:' || p_kind || ':' || ym, 0));

    SELECT last_seq INTO current_seq
      FROM naijue_erp.document_number_monthly_counter
     WHERE document_kind = p_kind AND year_month = ym
     FOR UPDATE;

    IF NOT FOUND THEN
        IF p_kind = 'SALES' THEN
            SELECT GREATEST(
                COALESCE((SELECT MAX(substring(number FROM pattern)::numeric) FROM naijue_erp.sales_header WHERE number ~ pattern), 0),
                COALESCE((SELECT MAX(substring(number FROM pattern)::numeric) FROM naijue_erp.runtime_document_number_allocation WHERE document_kind = 'SALES' AND number ~ pattern), 0)
            ) INTO seeded_num;
        ELSIF p_kind = 'TRANSFER' THEN
            SELECT GREATEST(
                COALESCE((SELECT MAX(substring(number FROM pattern)::numeric) FROM naijue_erp.transfer_header WHERE number ~ pattern), 0),
                COALESCE((SELECT MAX(substring(number FROM pattern)::numeric) FROM naijue_erp.runtime_document_number_allocation WHERE document_kind = 'TRANSFER' AND number ~ pattern), 0)
            ) INTO seeded_num;
        ELSIF p_kind = 'PURCHASE' THEN
            SELECT GREATEST(
                COALESCE((SELECT MAX(substring(number FROM pattern)::numeric) FROM naijue_erp.purchase_header WHERE number ~ pattern), 0),
                COALESCE((SELECT MAX(substring(number FROM pattern)::numeric) FROM naijue_erp.runtime_document_number_allocation WHERE document_kind = 'PURCHASE' AND number ~ pattern), 0)
            ) INTO seeded_num;
        ELSIF p_kind = 'STOCKTAKE' THEN
            SELECT COALESCE(MAX(substring(number FROM pattern)::numeric), 0)
              INTO seeded_num
              FROM naijue_erp.stocktake_header
             WHERE number ~ pattern;
        ELSE
            SELECT COALESCE(MAX(substring(number FROM pattern)::numeric), 0)
              INTO seeded_num
              FROM naijue_erp.replenishment_order
             WHERE number ~ pattern;
        END IF;

        IF COALESCE(seeded_num, 0) >= 9223372036854775807 THEN
            RAISE EXCEPTION 'Monthly document number sequence exhausted for % %', p_kind, ym USING ERRCODE = '23514';
        END IF;
        current_seq := COALESCE(seeded_num, 0)::bigint;
        INSERT INTO naijue_erp.document_number_monthly_counter (document_kind, year_month, last_seq)
        VALUES (p_kind, ym, current_seq);
    END IF;

    LOOP
        IF current_seq >= 9223372036854775807 THEN
            RAISE EXCEPTION 'Monthly document number sequence exhausted for % %', p_kind, ym USING ERRCODE = '23514';
        END IF;
        current_seq := current_seq + 1;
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
REVOKE ALL ON FUNCTION naijue_erp.next_monthly_document_number(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.next_monthly_document_number(text, date) TO erp_unified27_runtime_2393dbc6db9581c2;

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

COMMIT;
