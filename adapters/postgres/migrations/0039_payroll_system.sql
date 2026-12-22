-- Idempotent migration: Payroll System (工资管理) schema, RLS and runtime grants.
BEGIN ISOLATION LEVEL READ COMMITTED;

-- 1. 全局工资参数配置（单行 id = 1）
CREATE TABLE IF NOT EXISTS naijue_erp.payroll_config (
  id integer PRIMARY KEY CHECK (id = 1),
  public_cap_minor bigint NOT NULL DEFAULT 446200 CHECK (public_cap_minor >= 0),
  yoy_threshold_pct numeric(6, 2) NOT NULL DEFAULT 25.00 CHECK (yoy_threshold_pct >= 0),
  yoy_threshold_minor bigint NOT NULL DEFAULT 50000 CHECK (yoy_threshold_minor >= 0),
  updated_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO naijue_erp.payroll_config (id, public_cap_minor, yoy_threshold_pct, yoy_threshold_minor)
VALUES (1, 446200, 25.00, 50000)
ON CONFLICT (id) DO NOTHING;

-- 2. 工资门店档案（自动关联 naijue_erp.hall，同时兼容历史已关老店/外场）
CREATE TABLE IF NOT EXISTS naijue_erp.payroll_store_profile (
  id uuid PRIMARY KEY,
  hall_id uuid UNIQUE REFERENCES naijue_erp.hall(id),
  store_code text NOT NULL UNIQUE,
  name text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  aliases jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(aliases) = 'array'),
  cycle_type text NOT NULL DEFAULT 'NATURAL_MONTH' CHECK (cycle_type IN ('NATURAL_MONTH', 'CUSTOM_DAY_RANGE')),
  cycle_start_day smallint NOT NULL DEFAULT 1 CHECK (cycle_start_day BETWEEN 1 AND 31),
  cycle_end_day smallint NOT NULL DEFAULT 31 CHECK (cycle_end_day BETWEEN 1 AND 31),
  days_mode text NOT NULL DEFAULT 'NATURAL_DAYS' CHECK (days_mode IN ('NATURAL_DAYS', 'MANUAL')),
  default_template_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(default_template_json) = 'object'),
  sort_order integer NOT NULL DEFAULT 100,
  updated_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 3. 工资员工档案（按当前门店筛选，换店直接改 current_store_id；走对公卡即自动进财务工资表）
CREATE TABLE IF NOT EXISTS naijue_erp.payroll_employee (
  id uuid PRIMARY KEY,
  staff_id uuid REFERENCES naijue_erp.staff(id),
  name text NOT NULL,
  current_store_id uuid REFERENCES naijue_erp.payroll_store_profile(id),
  kind text NOT NULL DEFAULT 'MALL' CHECK (kind IN ('MALL', 'WAREHOUSE_FULLTIME', 'WAREHOUSE_HOURLY')),
  employment_status text NOT NULL DEFAULT 'ACTIVE' CHECK (employment_status IN ('ACTIVE', 'LEFT')),
  default_pay_account text NOT NULL DEFAULT 'PRIVATE_4203' CHECK (
    default_pay_account IN ('PUBLIC_6385', 'PUBLIC_5733', 'PRIVATE_4203', 'PRIVATE_8547', 'PRIVATE_6877', 'OTHER_PRIVATE')
  ),
  bank_account_no text NOT NULL DEFAULT '',
  bank_name text NOT NULL DEFAULT '',
  id_card text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  is_retired boolean NOT NULL DEFAULT false,
  base_salary_minor bigint NOT NULL DEFAULT 0,
  default_comm_minor bigint NOT NULL DEFAULT 30000,
  default_pension_minor bigint NOT NULL DEFAULT 0,
  default_medical_minor bigint NOT NULL DEFAULT 0,
  default_unemployment_minor bigint NOT NULL DEFAULT 0,
  default_extra_social_minor bigint NOT NULL DEFAULT 0,
  default_tax_minor bigint NOT NULL DEFAULT 0,
  default_hourly_rate_minor bigint NOT NULL DEFAULT 1800,
  note text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 100,
  updated_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS payroll_employee_name_kind_uidx
  ON naijue_erp.payroll_employee (name, kind);
CREATE INDEX IF NOT EXISTS payroll_employee_store_idx
  ON naijue_erp.payroll_employee (current_store_id, employment_status, sort_order);

-- 4. 电子表格快照表（商场按 店+月；仓库按 人 纵向多月单表；带乐观锁 version）
CREATE TABLE IF NOT EXISTS naijue_erp.payroll_sheet (
  id uuid PRIMARY KEY,
  entity_type text NOT NULL CHECK (entity_type IN ('MALL_STORE', 'WAREHOUSE_PERSON')),
  store_id uuid REFERENCES naijue_erp.payroll_store_profile(id),
  employee_id uuid REFERENCES naijue_erp.payroll_employee(id),
  period_month text NOT NULL,
  title text NOT NULL DEFAULT '',
  workbook_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(workbook_json) = 'object'),
  column_meta_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(column_meta_json) = 'array'),
  is_legacy_imported boolean NOT NULL DEFAULT false,
  verified_months jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(verified_months) = 'array'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payroll_sheet_entity_scope_check CHECK (
    (entity_type = 'MALL_STORE' AND store_id IS NOT NULL AND employee_id IS NULL AND period_month ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$')
    OR
    (entity_type = 'WAREHOUSE_PERSON' AND employee_id IS NOT NULL AND store_id IS NULL AND period_month = 'ALL')
  )
);
ALTER TABLE naijue_erp.payroll_sheet
  ADD COLUMN IF NOT EXISTS verified_months jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS payroll_sheet_mall_uidx
  ON naijue_erp.payroll_sheet (store_id, period_month)
  WHERE entity_type = 'MALL_STORE';
CREATE UNIQUE INDEX IF NOT EXISTS payroll_sheet_wh_uidx
  ON naijue_erp.payroll_sheet (employee_id)
  WHERE entity_type = 'WAREHOUSE_PERSON';
CREATE INDEX IF NOT EXISTS payroll_sheet_period_idx
  ON naijue_erp.payroll_sheet (period_month, entity_type);

-- 5. 结构化月度工资明细（商场与仓库统一按 period_month 落行，支撑同比异常、员工累计、分卡汇总）
CREATE TABLE IF NOT EXISTS naijue_erp.payroll_entry (
  id uuid PRIMARY KEY,
  sheet_id uuid NOT NULL REFERENCES naijue_erp.payroll_sheet(id) ON DELETE CASCADE,
  period_month text NOT NULL CHECK (period_month ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
  store_id uuid REFERENCES naijue_erp.payroll_store_profile(id),
  employee_id uuid REFERENCES naijue_erp.payroll_employee(id),
  employee_name_snapshot text NOT NULL,
  store_name_snapshot text NOT NULL DEFAULT '',
  work_days numeric(6, 2),
  actual_sales_minor bigint NOT NULL DEFAULT 0,
  gross_pay_minor bigint NOT NULL DEFAULT 0,
  social_insurance_minor bigint NOT NULL DEFAULT 0,
  net_pay_minor bigint NOT NULL DEFAULT 0,
  row_order integer NOT NULL DEFAULT 0,
  row_ref text NOT NULL DEFAULT '',
  extracted_metrics jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(extracted_metrics) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payroll_entry_period_idx
  ON naijue_erp.payroll_entry (period_month, store_id, row_order);
CREATE INDEX IF NOT EXISTS payroll_entry_employee_idx
  ON naijue_erp.payroll_entry (employee_id, period_month DESC);
CREATE INDEX IF NOT EXISTS payroll_entry_sheet_idx
  ON naijue_erp.payroll_entry (sheet_id, row_order);

-- 6. 单元格疑问标记与已解决留痕（永不物理删除，数据库层不授予 DELETE）
CREATE TABLE IF NOT EXISTS naijue_erp.payroll_cell_question (
  id uuid PRIMARY KEY,
  sheet_id uuid NOT NULL REFERENCES naijue_erp.payroll_sheet(id) ON DELETE CASCADE,
  period_month text,
  cell_ref text NOT NULL,
  row_label text NOT NULL DEFAULT '',
  col_label text NOT NULL DEFAULT '',
  question_note text NOT NULL,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED')),
  resolution_note text NOT NULL DEFAULT '',
  created_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  resolved_at timestamptz
);

CREATE INDEX IF NOT EXISTS payroll_cell_question_sheet_idx
  ON naijue_erp.payroll_cell_question (sheet_id, status, created_at DESC);

-- 7. 月度分卡付款汇总与历史汇总留档（按人聚合控对公上限，支持个别手改覆盖）
CREATE TABLE IF NOT EXISTS naijue_erp.payroll_payment_split (
  id uuid PRIMARY KEY,
  period_month text NOT NULL,
  employee_id uuid REFERENCES naijue_erp.payroll_employee(id),
  employee_name_snapshot text NOT NULL,
  store_names_summary text NOT NULL DEFAULT '',
  source_entry_ids jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(source_entry_ids) = 'array'),
  payable_minor bigint NOT NULL DEFAULT 0,
  public_6385_minor bigint NOT NULL DEFAULT 0,
  public_5733_minor bigint NOT NULL DEFAULT 0,
  private_4203_minor bigint NOT NULL DEFAULT 0,
  private_8547_minor bigint NOT NULL DEFAULT 0,
  private_6877_minor bigint NOT NULL DEFAULT 0,
  other_private_minor bigint NOT NULL DEFAULT 0,
  pay_account_label text NOT NULL DEFAULT '',
  bank_remark text NOT NULL DEFAULT '',
  is_manual_override boolean NOT NULL DEFAULT false,
  is_legacy_summary boolean NOT NULL DEFAULT false,
  legacy_source text NOT NULL DEFAULT '',
  updated_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS payroll_payment_split_active_uidx
  ON naijue_erp.payroll_payment_split (period_month, employee_id)
  WHERE is_legacy_summary = false AND employee_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS payroll_payment_split_period_idx
  ON naijue_erp.payroll_payment_split (period_month, is_legacy_summary);

-- 8. 财务工资表导出当月微调（个税/社保/通讯费临时调整，可选写回默认）
CREATE TABLE IF NOT EXISTS naijue_erp.payroll_finance_override (
  id uuid PRIMARY KEY,
  period_month text NOT NULL CHECK (period_month ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
  employee_id uuid NOT NULL REFERENCES naijue_erp.payroll_employee(id),
  company_entity text NOT NULL CHECK (company_entity IN ('NAIJUE', 'DILAN')),
  comm_minor bigint NOT NULL DEFAULT 0,
  pension_minor bigint NOT NULL DEFAULT 0,
  medical_minor bigint NOT NULL DEFAULT 0,
  unemployment_minor bigint NOT NULL DEFAULT 0,
  extra_social_minor bigint NOT NULL DEFAULT 0,
  tax_minor bigint NOT NULL DEFAULT 0,
  note text NOT NULL DEFAULT '',
  updated_by_account_id uuid REFERENCES naijue_erp.user_account(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payroll_finance_override_period_emp_key UNIQUE (period_month, employee_id)
);

-- Owner, RLS 与运行时权限（严格对齐 0003_finance_schema / 0039 标准）
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'payroll_config',
    'payroll_store_profile',
    'payroll_employee',
    'payroll_sheet',
    'payroll_entry',
    'payroll_cell_question',
    'payroll_payment_split',
    'payroll_finance_override'
  ] LOOP
    EXECUTE format('ALTER TABLE naijue_erp.%I OWNER TO erp35_owner_20261110_r3', t);
    EXECUTE format('ALTER TABLE naijue_erp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.%I', t);
    EXECUTE format(
      'CREATE POLICY standard_published_runtime ON naijue_erp.%I TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready())',
      t
    );
    IF t = 'payroll_cell_question' THEN
      EXECUTE format('REVOKE ALL ON TABLE naijue_erp.%I FROM erp_unified27_runtime_2393dbc6db9581c2', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE naijue_erp.%I TO erp_unified27_runtime_2393dbc6db9581c2', t);
    ELSE
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE naijue_erp.%I TO erp_unified27_runtime_2393dbc6db9581c2', t);
    END IF;
  END LOOP;
END
$$;

COMMIT;
