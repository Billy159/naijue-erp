-- 0041: 工资模块扩展付款账户（工行4861、超额对私卡）并自动关联系统员工主档
BEGIN;

ALTER TABLE naijue_erp.payroll_employee
  DROP CONSTRAINT IF EXISTS payroll_employee_default_pay_account_check;

ALTER TABLE naijue_erp.payroll_employee
  ADD CONSTRAINT payroll_employee_default_pay_account_check CHECK (
    default_pay_account IN ('PUBLIC_6385', 'PUBLIC_5733', 'PRIVATE_4203', 'PRIVATE_4861', 'PRIVATE_8547', 'PRIVATE_6877', 'OTHER_PRIVATE')
  );

ALTER TABLE naijue_erp.payroll_employee
  ADD COLUMN IF NOT EXISTS overflow_pay_account text NOT NULL DEFAULT 'PRIVATE_4203';

ALTER TABLE naijue_erp.payroll_employee
  DROP CONSTRAINT IF EXISTS payroll_employee_overflow_pay_account_check;

ALTER TABLE naijue_erp.payroll_employee
  ADD CONSTRAINT payroll_employee_overflow_pay_account_check CHECK (
    overflow_pay_account IN ('PRIVATE_4203', 'PRIVATE_4861', 'PRIVATE_8547', 'PRIVATE_6877', 'OTHER_PRIVATE')
  );

-- 自动关联线上员工主档（按姓名精确匹配未绑定的在职/历史发薪员工）
UPDATE naijue_erp.payroll_employee pe
SET staff_id = st.id
FROM naijue_erp.staff st
WHERE pe.staff_id IS NULL
  AND trim(pe.name) = trim(st.name);

-- 清理历史导入混入的表头脏数据“姓名”
DELETE FROM naijue_erp.payroll_employee pe
WHERE trim(pe.name) = '姓名'
  AND NOT EXISTS (SELECT 1 FROM naijue_erp.payroll_entry en WHERE en.employee_id = pe.id)
  AND NOT EXISTS (SELECT 1 FROM naijue_erp.payroll_sheet sh WHERE sh.employee_id = pe.id)
  AND NOT EXISTS (SELECT 1 FROM naijue_erp.payroll_payment_split ps WHERE ps.employee_id = pe.id)
  AND NOT EXISTS (SELECT 1 FROM naijue_erp.payroll_finance_override fo WHERE fo.employee_id = pe.id);

UPDATE naijue_erp.payroll_employee
SET employment_status = 'LEFT'
WHERE trim(name) = '姓名';

COMMIT;
