-- Finance module schema migration (idempotent, safe for fresh and previously migrated live test/prod DBs)
BEGIN;

CREATE SEQUENCE IF NOT EXISTS naijue_erp.finance_document_number_seq
  START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;
ALTER SEQUENCE naijue_erp.finance_document_number_seq OWNER TO erp35_owner_20261110_r3;

CREATE TABLE IF NOT EXISTS naijue_erp.finance_category (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('EXPENSE', 'INCOME')),
  code text NOT NULL,
  name text NOT NULL,
  parent_id uuid REFERENCES naijue_erp.finance_category(id),
  stat_group text NOT NULL CHECK (stat_group IN (
    'STAFF_PAYROLL', 'MALL_RENT_COMM', 'MALL_UTILITY_MISC',
    'LOGISTICS_WAREHOUSE', 'TRAVEL_OFFICE_TAX', 'INCOME_OTHER'
  )),
  include_in_profit boolean NOT NULL DEFAULT true,
  description text,
  is_leaf boolean NOT NULL DEFAULT true,
  enabled boolean NOT NULL DEFAULT true,
  version integer NOT NULL CHECK (version > 0),
  UNIQUE (kind, code),
  CONSTRAINT finance_category_kind_stat_group_chk CHECK (
    (kind = 'INCOME' AND stat_group = 'INCOME_OTHER')
    OR (kind = 'EXPENSE' AND stat_group <> 'INCOME_OTHER')
  )
);
ALTER TABLE naijue_erp.finance_category OWNER TO erp35_owner_20261110_r3;

ALTER TABLE naijue_erp.finance_category
  ADD COLUMN IF NOT EXISTS include_in_profit boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS description text;

CREATE TABLE IF NOT EXISTS naijue_erp.finance_document (
  id uuid PRIMARY KEY,
  number text NOT NULL UNIQUE,
  doc_kind text NOT NULL CHECK (doc_kind IN (
    'PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE', 'OTHER_INCOME', 'ACCOUNT_TRANSFER'
  )),
  business_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('DRAFT', 'APPROVED', 'VOID')),
  party_kind text CHECK (party_kind IN ('SUPPLIER', 'CUSTOMER')),
  party_id uuid,
  adjust_direction text CHECK (adjust_direction IN (
    'RECEIVABLE_UP', 'PAYABLE_UP', 'RECEIVABLE_DOWN', 'PAYABLE_DOWN'
  )),
  scope_kind text CHECK (scope_kind IN ('HALL', 'WAREHOUSE', 'HQ')),
  hall_id uuid REFERENCES naijue_erp.hall(id),
  from_account_id uuid REFERENCES naijue_erp.payment_account(id),
  to_account_id uuid REFERENCES naijue_erp.payment_account(id),
  total_amount numeric(18,2) NOT NULL CHECK (total_amount <> 0),
  discount_amount numeric(18,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  exclude_from_profit boolean NOT NULL DEFAULT false,
  note text,
  origin_kind text NOT NULL DEFAULT 'NATIVE' CHECK (origin_kind IN ('NATIVE', 'TPLUS_HISTORY')),
  source_number text,
  source_creator_name text,
  source_approver_name text,
  created_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  created_by_staff_id uuid REFERENCES naijue_erp.staff(id),
  approved_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  approved_by_staff_id uuid REFERENCES naijue_erp.staff(id),
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  approved_at timestamp with time zone,
  version integer NOT NULL CHECK (version > 0),
  importer_version integer NOT NULL DEFAULT 1 CHECK (importer_version > 0),
  CONSTRAINT finance_document_party_check CHECK (
    (doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST') AND party_kind IS NOT NULL AND party_id IS NOT NULL)
    OR (doc_kind = 'EXPENSE' AND ((party_kind IS NULL AND party_id IS NULL) OR (party_kind IS NOT NULL AND party_id IS NOT NULL)))
    OR (doc_kind IN ('OTHER_INCOME', 'ACCOUNT_TRANSFER') AND party_kind IS NULL AND party_id IS NULL)
  ),
  CONSTRAINT finance_document_adjust_check CHECK (
    (doc_kind = 'PARTY_ADJUST' AND adjust_direction IS NOT NULL AND total_amount > 0)
    OR (doc_kind <> 'PARTY_ADJUST' AND adjust_direction IS NULL)
  ),
  CONSTRAINT finance_document_transfer_check CHECK (
    (doc_kind = 'ACCOUNT_TRANSFER' AND from_account_id IS NOT NULL AND to_account_id IS NOT NULL AND from_account_id <> to_account_id AND total_amount > 0)
    OR (doc_kind <> 'ACCOUNT_TRANSFER' AND from_account_id IS NULL AND to_account_id IS NULL)
  ),
  CONSTRAINT finance_document_expense_scope_check CHECK (
    (doc_kind = 'EXPENSE' AND scope_kind IS NOT NULL AND ((scope_kind = 'HALL' AND hall_id IS NOT NULL) OR (scope_kind IN ('WAREHOUSE', 'HQ') AND hall_id IS NULL)))
    OR (doc_kind <> 'EXPENSE' AND scope_kind IS NULL AND hall_id IS NULL)
  ),
  CONSTRAINT finance_document_discount_sign_check CHECK (
    discount_amount = 0 OR (doc_kind IN ('PAYMENT', 'RECEIPT') AND total_amount > 0)
  )
);
ALTER TABLE naijue_erp.finance_document OWNER TO erp35_owner_20261110_r3;

ALTER TABLE naijue_erp.finance_document
  ADD COLUMN IF NOT EXISTS exclude_from_profit boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS importer_version integer NOT NULL DEFAULT 1 CHECK (importer_version > 0);

CREATE TABLE IF NOT EXISTS naijue_erp.finance_document_line (
  id uuid PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES naijue_erp.finance_document(id) ON DELETE CASCADE,
  line_no integer NOT NULL CHECK (line_no > 0),
  category_id uuid NOT NULL REFERENCES naijue_erp.finance_category(id),
  amount numeric(18,2) NOT NULL CHECK (amount <> 0),
  purpose text,
  UNIQUE (document_id, line_no)
);
ALTER TABLE naijue_erp.finance_document_line OWNER TO erp35_owner_20261110_r3;

CREATE TABLE IF NOT EXISTS naijue_erp.finance_document_settlement (
  id uuid PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES naijue_erp.finance_document(id) ON DELETE CASCADE,
  line_no integer NOT NULL CHECK (line_no > 0),
  payment_account_id uuid NOT NULL REFERENCES naijue_erp.payment_account(id),
  payment_method_id uuid REFERENCES naijue_erp.payment_method(id),
  amount numeric(18,2) NOT NULL CHECK (amount <> 0),
  UNIQUE (document_id, line_no)
);
ALTER TABLE naijue_erp.finance_document_settlement OWNER TO erp35_owner_20261110_r3;

CREATE TABLE IF NOT EXISTS naijue_erp.finance_opening_fund (
  payment_account_id uuid PRIMARY KEY REFERENCES naijue_erp.payment_account(id),
  opening_date date NOT NULL,
  amount numeric(18,2) NOT NULL,
  note text
);
ALTER TABLE naijue_erp.finance_opening_fund OWNER TO erp35_owner_20261110_r3;

CREATE TABLE IF NOT EXISTS naijue_erp.finance_opening_party (
  party_kind text NOT NULL CHECK (party_kind IN ('SUPPLIER', 'CUSTOMER')),
  party_id uuid NOT NULL,
  opening_date date NOT NULL,
  net_receivable numeric(18,2) NOT NULL,
  note text,
  PRIMARY KEY (party_kind, party_id)
);
ALTER TABLE naijue_erp.finance_opening_party OWNER TO erp35_owner_20261110_r3;

CREATE TABLE IF NOT EXISTS naijue_erp.finance_purchase_ap_bridge (
  id uuid PRIMARY KEY,
  number text NOT NULL,
  business_date date NOT NULL,
  business_type text NOT NULL CHECK (business_type IN ('PURCHASE', 'PURCHASE_RETURN')),
  supplier_id uuid NOT NULL REFERENCES naijue_erp.supplier(id),
  payable_amount numeric(18,2) NOT NULL,
  cash_paid_amount numeric(18,2) NOT NULL DEFAULT 0,
  payment_account_id uuid REFERENCES naijue_erp.payment_account(id),
  warehouse_name text,
  note text,
  status text NOT NULL DEFAULT 'APPROVED' CHECK (status IN ('APPROVED', 'VOID')),
  UNIQUE (number, supplier_id)
);
ALTER TABLE naijue_erp.finance_purchase_ap_bridge OWNER TO erp35_owner_20261110_r3;

CREATE TABLE IF NOT EXISTS naijue_erp.finance_operation (
  id uuid PRIMARY KEY,
  actor_account_id uuid NOT NULL REFERENCES naijue_erp.user_account(id),
  request_key text NOT NULL,
  request_hash text NOT NULL,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id uuid NOT NULL,
  old_version integer,
  new_version integer NOT NULL,
  before_values jsonb,
  after_values jsonb NOT NULL,
  result_data jsonb NOT NULL,
  occurred_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE (actor_account_id, request_key)
);
ALTER TABLE naijue_erp.finance_operation OWNER TO erp35_owner_20261110_r3;

-- Upgrade constraints cleanly on DBs that ran an earlier draft of 0003_finance_schema.sql
DO $$
BEGIN
  -- 1) Losslessly migrate legacy draft OTHER_PARTY rows before enforcing SUPPLIER/CUSTOMER-only CHECK constraints
  IF to_regclass('naijue_erp.other_party') IS NOT NULL THEN
    -- 1a) Fail closed if any referenced legacy other_party.code overlaps BOTH customer and supplier without unique exact-name disambiguation
    IF EXISTS (
      SELECT 1
      FROM naijue_erp.other_party op
      JOIN naijue_erp.customer c ON c.code = op.code
      JOIN naijue_erp.supplier s ON s.code = op.code
      WHERE (
        EXISTS (SELECT 1 FROM naijue_erp.finance_document d WHERE d.party_kind = 'OTHER_PARTY' AND d.party_id = op.id)
        OR EXISTS (SELECT 1 FROM naijue_erp.finance_opening_party fop WHERE fop.party_kind = 'OTHER_PARTY' AND fop.party_id = op.id)
      )
      AND NOT ((c.name = op.name AND s.name <> op.name) OR (s.name = op.name AND c.name <> op.name))
    ) THEN
      RAISE EXCEPTION 'AMBIGUOUS_LEGACY_OTHER_PARTY_CODE: 历史 OTHER_PARTY 编码同时命中客户与供应商档案且无法按名称唯一区分，中止升级以防串户';
    END IF;

    -- 1b) Remap finance_document rows whose legacy other_party maps uniquely to an existing customer or supplier
    UPDATE naijue_erp.finance_document d
    SET party_kind = 'CUSTOMER', party_id = c.id
    FROM naijue_erp.other_party op
    JOIN naijue_erp.customer c ON c.code = op.code
    WHERE d.party_kind = 'OTHER_PARTY' AND d.party_id = op.id
      AND (
        NOT EXISTS (SELECT 1 FROM naijue_erp.supplier s WHERE s.code = op.code)
        OR (c.name = op.name AND NOT EXISTS (SELECT 1 FROM naijue_erp.supplier s WHERE s.code = op.code AND s.name = op.name))
      );

    UPDATE naijue_erp.finance_document d
    SET party_kind = 'SUPPLIER', party_id = s.id
    FROM naijue_erp.other_party op
    JOIN naijue_erp.supplier s ON s.code = op.code
    WHERE d.party_kind = 'OTHER_PARTY' AND d.party_id = op.id
      AND (
        NOT EXISTS (SELECT 1 FROM naijue_erp.customer c WHERE c.code = op.code)
        OR (s.name = op.name AND NOT EXISTS (SELECT 1 FROM naijue_erp.customer c WHERE c.code = op.code AND c.name = op.name))
      );

    -- 1c) Fail closed if merging OTHER_PARTY openings would shift a non-zero balance onto a different opening_date
    IF EXISTS (
      SELECT 1
      FROM naijue_erp.finance_opening_party fop
      JOIN naijue_erp.other_party op ON fop.party_kind = 'OTHER_PARTY' AND fop.party_id = op.id
      JOIN naijue_erp.customer c ON c.code = op.code
      JOIN naijue_erp.finance_opening_party existing ON existing.party_kind = 'CUSTOMER' AND existing.party_id = c.id
      WHERE (
          NOT EXISTS (SELECT 1 FROM naijue_erp.supplier s WHERE s.code = op.code)
          OR (c.name = op.name AND NOT EXISTS (SELECT 1 FROM naijue_erp.supplier s WHERE s.code = op.code AND s.name = op.name))
        )
        AND existing.net_receivable <> 0 AND fop.net_receivable <> 0 AND existing.opening_date <> fop.opening_date
    ) OR EXISTS (
      SELECT 1
      FROM naijue_erp.finance_opening_party fop
      JOIN naijue_erp.other_party op ON fop.party_kind = 'OTHER_PARTY' AND fop.party_id = op.id
      JOIN naijue_erp.supplier s ON s.code = op.code
      JOIN naijue_erp.finance_opening_party existing ON existing.party_kind = 'SUPPLIER' AND existing.party_id = s.id
      WHERE (
          NOT EXISTS (SELECT 1 FROM naijue_erp.customer c WHERE c.code = op.code)
          OR (s.name = op.name AND NOT EXISTS (SELECT 1 FROM naijue_erp.customer c WHERE c.code = op.code AND c.name = op.name))
        )
        AND existing.net_receivable <> 0 AND fop.net_receivable <> 0 AND existing.opening_date <> fop.opening_date
    ) OR EXISTS (
      SELECT 1
      FROM naijue_erp.finance_opening_party fop
      JOIN naijue_erp.other_party op ON fop.party_kind = 'OTHER_PARTY' AND fop.party_id = op.id
      JOIN naijue_erp.customer c ON c.code = op.code
      WHERE (
          NOT EXISTS (SELECT 1 FROM naijue_erp.supplier s WHERE s.code = op.code)
          OR (c.name = op.name AND NOT EXISTS (SELECT 1 FROM naijue_erp.supplier s WHERE s.code = op.code AND s.name = op.name))
        )
        AND fop.net_receivable <> 0
      GROUP BY c.id
      HAVING COUNT(DISTINCT fop.opening_date) > 1
    ) OR EXISTS (
      SELECT 1
      FROM naijue_erp.finance_opening_party fop
      JOIN naijue_erp.other_party op ON fop.party_kind = 'OTHER_PARTY' AND fop.party_id = op.id
      JOIN naijue_erp.supplier s ON s.code = op.code
      WHERE (
          NOT EXISTS (SELECT 1 FROM naijue_erp.customer c WHERE c.code = op.code)
          OR (s.name = op.name AND NOT EXISTS (SELECT 1 FROM naijue_erp.customer c WHERE c.code = op.code AND c.name = op.name))
        )
        AND fop.net_receivable <> 0
      GROUP BY s.id
      HAVING COUNT(DISTINCT fop.opening_date) > 1
    ) THEN
      RAISE EXCEPTION 'LEGACY_OPENING_DATE_CONFLICT: 历史 OTHER_PARTY 与目标客户/供应商存在不同日期的非零期初余额，中止合并以防串期';
    END IF;

    -- Remap finance_opening_party rows whose legacy other_party maps uniquely to an existing customer or supplier
    INSERT INTO naijue_erp.finance_opening_party (party_kind, party_id, opening_date, net_receivable, note)
    SELECT 'CUSTOMER', c.id,
           COALESCE(MIN(fop.opening_date) FILTER (WHERE fop.net_receivable <> 0), MIN(fop.opening_date)),
           SUM(fop.net_receivable),
           MAX(fop.note)
    FROM naijue_erp.finance_opening_party fop
    JOIN naijue_erp.other_party op ON fop.party_kind = 'OTHER_PARTY' AND fop.party_id = op.id
    JOIN naijue_erp.customer c ON c.code = op.code
    WHERE (
      NOT EXISTS (SELECT 1 FROM naijue_erp.supplier s WHERE s.code = op.code)
      OR (c.name = op.name AND NOT EXISTS (SELECT 1 FROM naijue_erp.supplier s WHERE s.code = op.code AND s.name = op.name))
    )
    GROUP BY c.id
    ON CONFLICT (party_kind, party_id) DO UPDATE SET
      opening_date = CASE
        WHEN naijue_erp.finance_opening_party.net_receivable = 0 THEN EXCLUDED.opening_date
        ELSE naijue_erp.finance_opening_party.opening_date
      END,
      net_receivable = naijue_erp.finance_opening_party.net_receivable + EXCLUDED.net_receivable;

    DELETE FROM naijue_erp.finance_opening_party fop
    USING naijue_erp.other_party op, naijue_erp.customer c
    WHERE fop.party_kind = 'OTHER_PARTY' AND fop.party_id = op.id AND c.code = op.code
      AND (
        NOT EXISTS (SELECT 1 FROM naijue_erp.supplier s WHERE s.code = op.code)
        OR (c.name = op.name AND NOT EXISTS (SELECT 1 FROM naijue_erp.supplier s WHERE s.code = op.code AND s.name = op.name))
      );

    INSERT INTO naijue_erp.finance_opening_party (party_kind, party_id, opening_date, net_receivable, note)
    SELECT 'SUPPLIER', s.id,
           COALESCE(MIN(fop.opening_date) FILTER (WHERE fop.net_receivable <> 0), MIN(fop.opening_date)),
           SUM(fop.net_receivable),
           MAX(fop.note)
    FROM naijue_erp.finance_opening_party fop
    JOIN naijue_erp.other_party op ON fop.party_kind = 'OTHER_PARTY' AND fop.party_id = op.id
    JOIN naijue_erp.supplier s ON s.code = op.code
    WHERE (
      NOT EXISTS (SELECT 1 FROM naijue_erp.customer c WHERE c.code = op.code)
      OR (s.name = op.name AND NOT EXISTS (SELECT 1 FROM naijue_erp.customer c WHERE c.code = op.code AND c.name = op.name))
    )
    GROUP BY s.id
    ON CONFLICT (party_kind, party_id) DO UPDATE SET
      opening_date = CASE
        WHEN naijue_erp.finance_opening_party.net_receivable = 0 THEN EXCLUDED.opening_date
        ELSE naijue_erp.finance_opening_party.opening_date
      END,
      net_receivable = naijue_erp.finance_opening_party.net_receivable + EXCLUDED.net_receivable;

    DELETE FROM naijue_erp.finance_opening_party fop
    USING naijue_erp.other_party op, naijue_erp.supplier s
    WHERE fop.party_kind = 'OTHER_PARTY' AND fop.party_id = op.id AND s.code = op.code
      AND (
        NOT EXISTS (SELECT 1 FROM naijue_erp.customer c WHERE c.code = op.code)
        OR (s.name = op.name AND NOT EXISTS (SELECT 1 FROM naijue_erp.customer c WHERE c.code = op.code AND c.name = op.name))
      );
  END IF;

  -- Fail closed rather than bare-inserting into audited customer table or deleting posted OTHER_PARTY records
  IF EXISTS (SELECT 1 FROM naijue_erp.finance_document WHERE party_kind IS NOT NULL AND party_kind NOT IN ('SUPPLIER', 'CUSTOMER'))
     OR EXISTS (SELECT 1 FROM naijue_erp.finance_opening_party WHERE party_kind NOT IN ('SUPPLIER', 'CUSTOMER')) THEN
    RAISE EXCEPTION 'UNMAPPED_LEGACY_FINANCE_PARTY_KIND: 存在未匹配到既有客户或供应商的历史 OTHER_PARTY 财务记录，请先通过正常往来单位维护创建对应编码后再执行升级';
  END IF;

  DROP TABLE IF EXISTS naijue_erp.other_party CASCADE;

  -- 2) Losslessly disambiguate duplicate source_number rows FIRST (never delete posted companion cash legs)
  WITH ranked AS (
    SELECT id, source_number,
           ROW_NUMBER() OVER (
             PARTITION BY source_number
             ORDER BY version DESC, (number ~ '-(AP|RF|DR|ZZ[0-9]*|EX|IN|ZIN)$') ASC, created_at ASC, id ASC
           ) AS rn
    FROM naijue_erp.finance_document
    WHERE source_number IS NOT NULL
  )
  UPDATE naijue_erp.finance_document d
  SET source_number = d.source_number || '#legacy:' || d.id::text
  FROM ranked r
  WHERE d.id = r.id AND r.rn > 1;

  -- 3) Normalize primary legacy source_number prefixes (companions are already tagged #legacy:)
  UPDATE naijue_erp.finance_document d
  SET source_number = 'FY:' || substr(d.source_number, 4)
  WHERE d.doc_kind = 'EXPENSE'
    AND d.source_number LIKE 'BE:%'
    AND d.source_number NOT LIKE '%#legacy:%'
    AND NOT EXISTS (
      SELECT 1 FROM naijue_erp.finance_document e
      WHERE e.source_number = 'FY:' || substr(d.source_number, 4)
    );

  UPDATE naijue_erp.finance_document d
  SET source_number = 'YH:' || substr(d.source_number, 4)
  WHERE d.doc_kind = 'ACCOUNT_TRANSFER'
    AND d.source_number LIKE 'BT:%'
    AND d.source_number NOT LIKE '%#legacy:%'
    AND NOT EXISTS (
      SELECT 1 FROM naijue_erp.finance_document e
      WHERE e.source_number = 'YH:' || substr(d.source_number, 4)
    );

  UPDATE naijue_erp.finance_document d
  SET source_number = 'QTYS:' || substr(d.source_number, 4)
  WHERE d.doc_kind = 'PARTY_ADJUST'
    AND d.source_number LIKE 'OR:%'
    AND d.source_number NOT LIKE '%#legacy:%'
    AND NOT EXISTS (
      SELECT 1 FROM naijue_erp.finance_document e
      WHERE e.source_number = 'QTYS:' || substr(d.source_number, 4)
    );

  UPDATE naijue_erp.finance_document d
  SET source_number = 'QTYF:' || substr(d.source_number, 4)
  WHERE d.doc_kind IN ('RECEIPT', 'PARTY_ADJUST')
    AND d.source_number LIKE 'OP:%'
    AND d.source_number NOT LIKE '%#legacy:%'
    AND NOT EXISTS (
      SELECT 1 FROM naijue_erp.finance_document e
      WHERE e.source_number = 'QTYF:' || substr(d.source_number, 4)
    );

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_document_party_kind_check' AND conrelid = 'naijue_erp.finance_document'::regclass) THEN
    ALTER TABLE naijue_erp.finance_document DROP CONSTRAINT finance_document_party_kind_check;
  END IF;
  ALTER TABLE naijue_erp.finance_document ADD CONSTRAINT finance_document_party_kind_check CHECK (party_kind IN ('SUPPLIER', 'CUSTOMER'));

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_document_scope_kind_check' AND conrelid = 'naijue_erp.finance_document'::regclass) THEN
    ALTER TABLE naijue_erp.finance_document DROP CONSTRAINT finance_document_scope_kind_check;
  END IF;
  ALTER TABLE naijue_erp.finance_document ADD CONSTRAINT finance_document_scope_kind_check CHECK (scope_kind IN ('HALL', 'WAREHOUSE', 'HQ'));

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_document_total_amount_check' AND conrelid = 'naijue_erp.finance_document'::regclass) THEN
    ALTER TABLE naijue_erp.finance_document DROP CONSTRAINT finance_document_total_amount_check;
  END IF;
  ALTER TABLE naijue_erp.finance_document ADD CONSTRAINT finance_document_total_amount_check CHECK (total_amount <> 0);

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_document_party_check' AND conrelid = 'naijue_erp.finance_document'::regclass) THEN
    ALTER TABLE naijue_erp.finance_document DROP CONSTRAINT finance_document_party_check;
  END IF;
  ALTER TABLE naijue_erp.finance_document ADD CONSTRAINT finance_document_party_check CHECK (
    (doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST') AND party_kind IS NOT NULL AND party_id IS NOT NULL)
    OR (doc_kind = 'EXPENSE' AND ((party_kind IS NULL AND party_id IS NULL) OR (party_kind IS NOT NULL AND party_id IS NOT NULL)))
    OR (doc_kind IN ('OTHER_INCOME', 'ACCOUNT_TRANSFER') AND party_kind IS NULL AND party_id IS NULL)
  );

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_document_adjust_check' AND conrelid = 'naijue_erp.finance_document'::regclass) THEN
    ALTER TABLE naijue_erp.finance_document DROP CONSTRAINT finance_document_adjust_check;
  END IF;
  ALTER TABLE naijue_erp.finance_document ADD CONSTRAINT finance_document_adjust_check CHECK (
    (doc_kind = 'PARTY_ADJUST' AND adjust_direction IS NOT NULL AND total_amount > 0)
    OR (doc_kind <> 'PARTY_ADJUST' AND adjust_direction IS NULL)
  );

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_document_transfer_check' AND conrelid = 'naijue_erp.finance_document'::regclass) THEN
    ALTER TABLE naijue_erp.finance_document DROP CONSTRAINT finance_document_transfer_check;
  END IF;
  ALTER TABLE naijue_erp.finance_document ADD CONSTRAINT finance_document_transfer_check CHECK (
    (doc_kind = 'ACCOUNT_TRANSFER' AND from_account_id IS NOT NULL AND to_account_id IS NOT NULL AND from_account_id <> to_account_id AND total_amount > 0)
    OR (doc_kind <> 'ACCOUNT_TRANSFER' AND from_account_id IS NULL AND to_account_id IS NULL)
  );

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_document_expense_scope_check' AND conrelid = 'naijue_erp.finance_document'::regclass) THEN
    ALTER TABLE naijue_erp.finance_document DROP CONSTRAINT finance_document_expense_scope_check;
  END IF;
  ALTER TABLE naijue_erp.finance_document ADD CONSTRAINT finance_document_expense_scope_check CHECK (
    (doc_kind = 'EXPENSE' AND scope_kind IS NOT NULL AND ((scope_kind = 'HALL' AND hall_id IS NOT NULL) OR (scope_kind IN ('WAREHOUSE', 'HQ') AND hall_id IS NULL)))
    OR (doc_kind <> 'EXPENSE' AND scope_kind IS NULL AND hall_id IS NULL)
  );

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_document_discount_sign_check' AND conrelid = 'naijue_erp.finance_document'::regclass) THEN
    ALTER TABLE naijue_erp.finance_document ADD CONSTRAINT finance_document_discount_sign_check CHECK (
      discount_amount = 0 OR (doc_kind IN ('PAYMENT', 'RECEIPT') AND total_amount > 0)
    );
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_document_line_amount_check' AND conrelid = 'naijue_erp.finance_document_line'::regclass) THEN
    ALTER TABLE naijue_erp.finance_document_line DROP CONSTRAINT finance_document_line_amount_check;
  END IF;
  ALTER TABLE naijue_erp.finance_document_line ADD CONSTRAINT finance_document_line_amount_check CHECK (amount <> 0);

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_document_settlement_amount_check' AND conrelid = 'naijue_erp.finance_document_settlement'::regclass) THEN
    ALTER TABLE naijue_erp.finance_document_settlement DROP CONSTRAINT finance_document_settlement_amount_check;
  END IF;
  ALTER TABLE naijue_erp.finance_document_settlement ADD CONSTRAINT finance_document_settlement_amount_check CHECK (amount <> 0);

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_opening_party_party_kind_check' AND conrelid = 'naijue_erp.finance_opening_party'::regclass) THEN
    ALTER TABLE naijue_erp.finance_opening_party DROP CONSTRAINT finance_opening_party_party_kind_check;
  END IF;
  ALTER TABLE naijue_erp.finance_opening_party ADD CONSTRAINT finance_opening_party_party_kind_check CHECK (party_kind IN ('SUPPLIER', 'CUSTOMER'));

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_purchase_ap_bridge_number_key' AND conrelid = 'naijue_erp.finance_purchase_ap_bridge'::regclass) THEN
    ALTER TABLE naijue_erp.finance_purchase_ap_bridge DROP CONSTRAINT finance_purchase_ap_bridge_number_key;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'finance_purchase_ap_bridge_number_supplier_id_key' AND conrelid = 'naijue_erp.finance_purchase_ap_bridge'::regclass) THEN
    ALTER TABLE naijue_erp.finance_purchase_ap_bridge ADD CONSTRAINT finance_purchase_ap_bridge_number_supplier_id_key UNIQUE (number, supplier_id);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS finance_category_kind_code_idx ON naijue_erp.finance_category (kind, code COLLATE "C", id);
CREATE INDEX IF NOT EXISTS finance_document_kind_date_idx ON naijue_erp.finance_document (doc_kind, business_date DESC, id);
CREATE UNIQUE INDEX IF NOT EXISTS finance_document_source_number_uidx ON naijue_erp.finance_document (source_number) WHERE source_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS finance_document_party_approved_idx ON naijue_erp.finance_document (party_kind, party_id, business_date, id) WHERE status = 'APPROVED' AND party_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS finance_document_expense_approved_idx ON naijue_erp.finance_document (business_date, scope_kind, hall_id) WHERE doc_kind IN ('EXPENSE', 'OTHER_INCOME') AND status = 'APPROVED';
CREATE INDEX IF NOT EXISTS finance_document_transfer_from_idx ON naijue_erp.finance_document (from_account_id, business_date, id) WHERE doc_kind = 'ACCOUNT_TRANSFER' AND status = 'APPROVED';
CREATE INDEX IF NOT EXISTS finance_document_transfer_to_idx ON naijue_erp.finance_document (to_account_id, business_date, id) WHERE doc_kind = 'ACCOUNT_TRANSFER' AND status = 'APPROVED';
CREATE INDEX IF NOT EXISTS finance_document_line_doc_idx ON naijue_erp.finance_document_line (document_id, line_no);
CREATE INDEX IF NOT EXISTS finance_document_line_cat_idx ON naijue_erp.finance_document_line (category_id);
CREATE INDEX IF NOT EXISTS finance_document_settlement_doc_idx ON naijue_erp.finance_document_settlement (document_id, line_no);
CREATE INDEX IF NOT EXISTS finance_document_settlement_acc_idx ON naijue_erp.finance_document_settlement (payment_account_id);
CREATE INDEX IF NOT EXISTS finance_purchase_ap_bridge_sup_idx ON naijue_erp.finance_purchase_ap_bridge (supplier_id, business_date, id) WHERE status = 'APPROVED';
CREATE INDEX IF NOT EXISTS finance_purchase_ap_bridge_acc_idx ON naijue_erp.finance_purchase_ap_bridge (payment_account_id, business_date, id) WHERE status = 'APPROVED' AND cash_paid_amount <> 0;
CREATE INDEX IF NOT EXISTS sales_settlement_account_sales_idx ON naijue_erp.sales_settlement (payment_account_id, sales_id);

DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'finance_category', 'finance_document', 'finance_document_line',
    'finance_document_settlement', 'finance_opening_fund', 'finance_opening_party',
    'finance_purchase_ap_bridge', 'finance_operation'
  ] LOOP
    EXECUTE format('ALTER TABLE naijue_erp.%I ENABLE ROW LEVEL SECURITY', tbl);
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_policies
      WHERE schemaname = 'naijue_erp' AND tablename = tbl AND policyname = 'standard_published_finance_runtime'
    ) THEN
      EXECUTE format(
        'CREATE POLICY standard_published_finance_runtime ON naijue_erp.%I TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready())',
        tbl
      );
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE naijue_erp.%I TO erp_unified27_runtime_2393dbc6db9581c2', tbl);
  END LOOP;
END $$;

GRANT USAGE, SELECT, UPDATE ON SEQUENCE naijue_erp.finance_document_number_seq TO erp_unified27_runtime_2393dbc6db9581c2;

-- Enable FINANCE role in staff/account maintenance & payment/party maintenance DB triggers
DO $$
DECLARE fn_def text; next_def text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef('naijue_erp.maintenance_check_staff_accounts(naijue_erp.audit_change,jsonb,jsonb,boolean)'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('''FINANCE''' IN fn_def) = 0 THEN
    next_def := replace(fn_def, '''ADMIN'',''WAREHOUSE'',''SALESPERSON''', '''ADMIN'',''FINANCE'',''WAREHOUSE'',''SALESPERSON''');
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.validate_maintenance_root_commit()'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('''FINANCE''' IN fn_def) = 0 THEN
    next_def := replace(fn_def, '''ADMIN'',''WAREHOUSE'',''SALESPERSON''', '''ADMIN'',''FINANCE'',''WAREHOUSE'',''SALESPERSON''');
    EXECUTE next_def;
  END IF;

  SELECT pg_catalog.pg_get_functiondef('naijue_erp.guard_maintenance_audit_actor()'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('''FINANCE''' IN fn_def) = 0 THEN
    next_def := replace(
      fn_def,
      '(actor.role=''WAREHOUSE'' AND NEW.object_type NOT IN (''STAFF'',''ACCOUNT''))',
      '(actor.role=''WAREHOUSE'' AND NEW.object_type NOT IN (''STAFF'',''ACCOUNT'')) OR (actor.role=''FINANCE'' AND NEW.object_type IN (''PAYMENT_METHOD'',''PAYMENT_ACCOUNT'',''CUSTOMER'',''SUPPLIER''))'
    );
    EXECUTE next_def;
  ELSIF fn_def IS NOT NULL AND position('''CUSTOMER''' IN fn_def) = 0 THEN
    next_def := regexp_replace(
      fn_def,
      '\(actor\.role=''FINANCE'' AND NEW\.object_type IN \(''PAYMENT_METHOD'',\s*''PAYMENT_ACCOUNT''\)\)',
      '(actor.role=''FINANCE'' AND NEW.object_type IN (''PAYMENT_METHOD'',''PAYMENT_ACCOUNT'',''CUSTOMER'',''SUPPLIER''))'
    );
    EXECUTE next_def;
  END IF;
END $$;

-- Keep finance_purchase_ap_bridge.supplier_id synchronized when a live purchase_header changes supplier
-- so editing a PO's supplier never resurrects the old supplier's bridge AP or orphans historical cash paid.
CREATE OR REPLACE FUNCTION naijue_erp.sync_finance_purchase_bridge_supplier() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
AS $$
DECLARE
  v_old_bridge naijue_erp.finance_purchase_ap_bridge%ROWTYPE;
  v_new_bridge naijue_erp.finance_purchase_ap_bridge%ROWTYPE;
BEGIN
  IF OLD.supplier_id IS NOT DISTINCT FROM NEW.supplier_id THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('naijue:finance-po-bridge:' || OLD.number, 0));
  IF EXISTS (
    SELECT 1 FROM naijue_erp.purchase_header ph
    WHERE ph.id <> NEW.id AND ph.number = OLD.number AND ph.supplier_id = OLD.supplier_id
  ) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_new_bridge
    FROM naijue_erp.finance_purchase_ap_bridge
   WHERE number = NEW.number AND supplier_id = NEW.supplier_id
   FOR UPDATE;
  IF FOUND AND NOT EXISTS (
    SELECT 1 FROM naijue_erp.purchase_header ph2
    WHERE ph2.id <> NEW.id AND ph2.number = NEW.number AND ph2.supplier_id = NEW.supplier_id
  ) THEN
    RAISE EXCEPTION 'FINANCE_PURCHASE_BRIDGE_SUPPLIER_CONFLICT'
      USING ERRCODE = '23514',
            DETAIL = 'number=' || OLD.number;
  END IF;
  SELECT * INTO v_old_bridge
    FROM naijue_erp.finance_purchase_ap_bridge
   WHERE number = OLD.number AND supplier_id = OLD.supplier_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_new_bridge.id IS NULL THEN
    UPDATE naijue_erp.finance_purchase_ap_bridge
       SET supplier_id = NEW.supplier_id
     WHERE id = v_old_bridge.id;
  ELSE
    RAISE EXCEPTION 'FINANCE_PURCHASE_BRIDGE_SUPPLIER_CONFLICT'
      USING ERRCODE = '23514',
            DETAIL = 'number=' || OLD.number;
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION naijue_erp.sync_finance_purchase_bridge_supplier() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.sync_finance_purchase_bridge_supplier() FROM PUBLIC;

DO $$
BEGIN
  IF to_regclass('naijue_erp.purchase_header') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS sync_finance_purchase_bridge_supplier ON naijue_erp.purchase_header;
    CREATE TRIGGER sync_finance_purchase_bridge_supplier
      AFTER UPDATE OF supplier_id ON naijue_erp.purchase_header
      FOR EACH ROW
      WHEN (OLD.supplier_id IS DISTINCT FROM NEW.supplier_id)
      EXECUTE FUNCTION naijue_erp.sync_finance_purchase_bridge_supplier();
  END IF;
END $$;

-- Keep finance_document_number_seq ahead of any existing numbered finance_document tail
-- so imported historical documents never collide with newly created native document numbers.
DO $$
DECLARE
  v_max_tail bigint;
  v_last_val bigint;
  v_is_called boolean;
BEGIN
  SELECT COALESCE(MAX(substring(number FROM '([0-9]+)$')::bigint), 0)
    INTO v_max_tail
    FROM naijue_erp.finance_document
   WHERE number ~ '^[A-Z]+-[0-9]{4}-[0-9]{2}-[0-9]+$';

  SELECT last_value, is_called
    INTO v_last_val, v_is_called
    FROM naijue_erp.finance_document_number_seq;

  IF v_max_tail > 0 AND (NOT v_is_called OR v_last_val < v_max_tail) THEN
    PERFORM setval('naijue_erp.finance_document_number_seq', v_max_tail, true);
  END IF;
END $$;

COMMIT;
