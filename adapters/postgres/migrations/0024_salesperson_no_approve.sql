-- Idempotent migration: forbid pure SALESPERSON accounts from APPROVE (in addition to UNAPPROVE)
-- on both SALES and TRANSFER documents inside assert_unified_current_actor while preserving multi-role checks.

BEGIN ISOLATION LEVEL READ COMMITTED;

DO $$
DECLARE
  fn_def text;
  next_def text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef('naijue_erp.assert_unified_current_actor(uuid,timestamp with time zone,text,uuid,text)'::regprocedure) INTO fn_def;
  IF fn_def IS NOT NULL AND position('command = ''UNAPPROVE''' IN fn_def) > 0 THEN
    next_def := replace(fn_def, 'command = ''UNAPPROVE''', 'command IN (''APPROVE'',''UNAPPROVE'')');
    EXECUTE next_def;
  ELSIF fn_def IS NOT NULL AND position('command=''UNAPPROVE''' IN fn_def) > 0 THEN
    next_def := replace(fn_def, 'command=''UNAPPROVE''', 'command IN (''APPROVE'',''UNAPPROVE'')');
    EXECUTE next_def;
  END IF;
END $$;

COMMIT;
