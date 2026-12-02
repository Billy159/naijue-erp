-- Idempotent Task 1 patch:
-- 1. Grant EXECUTE on naijue_erp.standard_import_record_proof(uuid) to runtime role (fixes historical unapprove 42501)
-- 2. Seed season (春, 夏, 秋, 冬) with exact deterministic ID for 冬 matching master-9 candidates
-- 3. Seed size_group SHOES (38..44), KIDS (90..140), and set FREE 无尺码 code='900'
-- Does NOT modify schema_migration (preserves exact 27-migration lineage).

BEGIN ISOLATION LEVEL READ COMMITTED;

DO $$
DECLARE
  r text;
  fn_sql text;
BEGIN
  FOR r IN
    SELECT rolname FROM pg_roles
    WHERE rolname IN ('erp_unified27_runtime_2393dbc6db9581c2', 'naijue_app_runtime')
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION naijue_erp.standard_import_record_proof(uuid) TO %I', r);
  END LOOP;

  SELECT pg_get_functiondef('naijue_erp.guard_unified_document()'::regprocedure) INTO STRICT fn_sql;
  IF position('(original_audit->''after_values''-ARRAY[''baseline'',''sourceRecordId''])' in fn_sql) > 0 THEN
    fn_sql := replace(
      fn_sql,
      '(original_audit->''after_values''-ARRAY[''baseline'',''sourceRecordId''])',
      '((original_audit->''after_values'')-ARRAY[''baseline'',''sourceRecordId''])'
    );
    EXECUTE fn_sql;
    ALTER FUNCTION naijue_erp.guard_unified_document() OWNER TO erp35_owner_20261110_r3;
    REVOKE ALL ON FUNCTION naijue_erp.guard_unified_document() FROM PUBLIC;
  END IF;
END $$;

-- ① Season: 春, 夏, 秋, 冬 (冬 id matches master-9 SCOPED-NATIVE-ROWS.private.json)
INSERT INTO naijue_erp.season (id, code, name, display_order)
VALUES
  ('c1f7e580-1101-4a01-8001-000000000001'::uuid, 'SEASON_SPRING', '春', 0),
  ('c1f7e580-1102-4a02-8002-000000000002'::uuid, 'SEASON_SUMMER', '夏', 1),
  ('c1f7e580-1103-4a03-8003-000000000003'::uuid, 'SEASON_AUTUMN', '秋', 2),
  ('bd677dd4-010d-e05b-0ad9-cf35db7ca700'::uuid, 'SEASON_WINTER', '冬', 3)
ON CONFLICT (id) DO UPDATE
SET code = EXCLUDED.code,
    name = EXCLUDED.name,
    display_order = EXCLUDED.display_order;

-- ⑦ FREE 无尺码 code = '900'
UPDATE naijue_erp.size s
SET code = '900'
FROM naijue_erp.size_group_member m
JOIN naijue_erp.size_group g ON g.id = m.size_group_id
WHERE m.size_id = s.id
  AND g.code = 'FREE'
  AND s.name = '无尺码'
  AND (s.code IS NULL OR s.code = '');

-- ⑦ Size group SHOES (38..44) and KIDS (90..140)
INSERT INTO naijue_erp.size_group (id, code, name)
VALUES
  ('c1f7e580-2001-4b01-8001-000000000001'::uuid, 'SHOES', '鞋码'),
  ('c1f7e580-2002-4b02-8002-000000000002'::uuid, 'KIDS', '童装尺码')
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO naijue_erp.size (id, code, name)
VALUES
  ('c1f7e580-2101-4c01-8001-000000000038'::uuid, '38', '38'),
  ('c1f7e580-2101-4c01-8001-000000000039'::uuid, '39', '39'),
  ('c1f7e580-2101-4c01-8001-000000000040'::uuid, '40', '40'),
  ('c1f7e580-2101-4c01-8001-000000000041'::uuid, '41', '41'),
  ('c1f7e580-2101-4c01-8001-000000000042'::uuid, '42', '42'),
  ('c1f7e580-2101-4c01-8001-000000000043'::uuid, '43', '43'),
  ('c1f7e580-2101-4c01-8001-000000000044'::uuid, '44', '44'),
  ('c1f7e580-2102-4c02-8002-000000000090'::uuid, '90', '90'),
  ('c1f7e580-2102-4c02-8002-000000000100'::uuid, '100', '100'),
  ('c1f7e580-2102-4c02-8002-000000000110'::uuid, '110', '110'),
  ('c1f7e580-2102-4c02-8002-000000000120'::uuid, '120', '120'),
  ('c1f7e580-2102-4c02-8002-000000000130'::uuid, '130', '130'),
  ('c1f7e580-2102-4c02-8002-000000000140'::uuid, '140', '140')
ON CONFLICT (id) DO UPDATE SET code = EXCLUDED.code, name = EXCLUDED.name;

INSERT INTO naijue_erp.size_group_member (size_group_id, size_id, display_order)
SELECT sg.id, v.size_id, v.ord
FROM naijue_erp.size_group sg
JOIN (VALUES
  ('SHOES', 'c1f7e580-2101-4c01-8001-000000000038'::uuid, 0),
  ('SHOES', 'c1f7e580-2101-4c01-8001-000000000039'::uuid, 1),
  ('SHOES', 'c1f7e580-2101-4c01-8001-000000000040'::uuid, 2),
  ('SHOES', 'c1f7e580-2101-4c01-8001-000000000041'::uuid, 3),
  ('SHOES', 'c1f7e580-2101-4c01-8001-000000000042'::uuid, 4),
  ('SHOES', 'c1f7e580-2101-4c01-8001-000000000043'::uuid, 5),
  ('SHOES', 'c1f7e580-2101-4c01-8001-000000000044'::uuid, 6),
  ('KIDS',  'c1f7e580-2102-4c02-8002-000000000090'::uuid, 0),
  ('KIDS',  'c1f7e580-2102-4c02-8002-000000000100'::uuid, 1),
  ('KIDS',  'c1f7e580-2102-4c02-8002-000000000110'::uuid, 2),
  ('KIDS',  'c1f7e580-2102-4c02-8002-000000000120'::uuid, 3),
  ('KIDS',  'c1f7e580-2102-4c02-8002-000000000130'::uuid, 4),
  ('KIDS',  'c1f7e580-2102-4c02-8002-000000000140'::uuid, 5)
) AS v(group_code, size_id, ord) ON v.group_code = sg.code
ON CONFLICT (size_group_id, size_id) DO UPDATE SET display_order = EXCLUDED.display_order;

COMMIT;
