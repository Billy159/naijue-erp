"""Narrow document-conversion successor rendered from the frozen 166 catalog."""

CONTEXT=r"""
CREATE FUNCTION naijue_erp.historical_draft_batch_context(batch uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,naijue_erp,pg_temp AS $delta$
 SELECT a.after_values->'request'->'payload'->'delta'
 FROM naijue_erp.audit_change a JOIN naijue_erp.operation_receipt r ON r.id=a.operation_id
 WHERE a.object_type='IMPORT' AND a.object_id=batch AND r.target_type='IMPORT' AND r.target_id=batch
   AND a.action='IMPORT_STAGE' AND r.action=a.action AND r.status='COMMITTED'
   AND a.actor_account_id=r.actor_account_id AND a.occurred_at=r.completed_at
   AND a.after_values->>'profile'='STANDARD_IMPORT_SQL_V1' AND a.after_values->>'phase'='DOCUMENT_STAGE'
   AND a.after_values->'request'->>'batch_id'=batch::text
   AND a.after_values->'request'->'payload'->'delta'->>'format'='TPLUS_DRAFT_DOCUMENT_DELTA_CANDIDATE_V1'
   AND r.result_data->>'phase'='DOCUMENT_STAGE'
   AND a.after_values->'checkpoint'->'expected'=a.after_values->'request'->'payload'->'expected'
   AND EXISTS(SELECT 1 FROM naijue_erp.import_batch b
      WHERE b.id=(a.after_values->'request'->'payload'->>'baseline_batch_id')::uuid
       AND b.inventory_mode='CUTOFF_STOCK_BASELINE' AND b.status='IMPORTED'
       AND b.source_name=a.after_values->'request'->>'namespace'
       AND b.source_hash=a.after_values->'request'->>'package_manifest_sha256'
       AND b.cutoff_at=(a.after_values->'request'->>'cutoff_at')::timestamptz)
 $delta$;
REVOKE ALL ON FUNCTION naijue_erp.historical_draft_batch_context(uuid) FROM PUBLIC;
"""

PREPARE=r"""
 IF command_phase NOT IN ('DOCUMENTS','PUBLISH') THEN
  RAISE EXCEPTION 'DRAFT_DELTA_ONLY_DOCUMENT_PHASES' USING ERRCODE='23514'; END IF;
 delta_adoption:=CASE WHEN payload->>'mode'='STAGE' THEN payload->'delta'
                     ELSE naijue_erp.historical_draft_batch_context(batch) END;
 IF delta_adoption IS NULL OR delta_adoption-ARRAY['format','source_candidate_sha256','source_review_sha256','rows','documents','source_status','stock_state']<>'{}'
  OR delta_adoption->>'format' IS DISTINCT FROM 'TPLUS_DRAFT_DOCUMENT_DELTA_CANDIDATE_V1'
  OR delta_adoption->>'source_status' IS DISTINCT FROM 'DRAFT' OR delta_adoption->>'stock_state' IS DISTINCT FROM 'UNKNOWN'
  OR (delta_adoption->>'source_candidate_sha256' ~ '^[0-9a-f]{64}$') IS DISTINCT FROM true
  OR (delta_adoption->>'source_review_sha256' ~ '^[0-9a-f]{64}$') IS DISTINCT FROM true
  OR jsonb_typeof(delta_adoption->'rows') IS DISTINCT FROM 'array'
  OR jsonb_typeof(delta_adoption->'documents') IS DISTINCT FROM 'array'
  OR jsonb_array_length(delta_adoption->'documents')=0
  OR (SELECT count(*) FROM jsonb_array_elements(delta_adoption->'rows') x WHERE x->>'entity_type'='TRANSFER_HEADER')
      <> jsonb_array_length(delta_adoption->'documents')
  OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(delta_adoption->'rows') x WHERE x->>'entity_type'='TRANSFER_LINE')
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(delta_adoption->'documents') x WHERE x->>'kind' IS DISTINCT FROM 'TRANSFER')
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(delta_adoption->'rows') x
      WHERE (x->>'entity_type' IN ('TRANSFER_HEADER','TRANSFER_LINE')) IS DISTINCT FROM true
       OR (x->>'entity_type'='TRANSFER_HEADER' AND x->'fields'->>'status' IS DISTINCT FROM 'DRAFT'))
 THEN RAISE EXCEPTION 'DRAFT_DELTA_SOURCE_OR_UNKNOWN_STOCK_REQUIRED' USING ERRCODE='23514'; END IF;
 IF payload->>'mode'='STAGE' THEN
  IF NOT naijue_erp.standard_business_ready() THEN RAISE EXCEPTION 'DRAFT_DELTA_ORIGINAL_PUBLICATION_REQUIRED' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(delta_adoption->'rows') x JOIN naijue_erp.import_record s
       ON (s.source_system=request->>'namespace' AND s.source_entity_type=x->>'entity_type' AND s.source_key=x->>'source_key')
          OR (s.target_type=x->>'entity_type' AND s.target_id=(x->>'target_id')::uuid)) THEN
   RAISE EXCEPTION 'DRAFT_DELTA_EXISTING_SOURCE_OR_TARGET' USING ERRCODE='23505'; END IF;
 ELSIF command_phase='DOCUMENTS' THEN
  IF jsonb_typeof(payload->'rows') IS DISTINCT FROM 'array'
   OR jsonb_typeof(payload->'documents') IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'DRAFT_DELTA_FIXED_SOURCE_ROWS_DIFFER' USING ERRCODE='23514'; END IF;
  -- Compare full JSON values. JSON containment would also accept changed row shapes.
  IF EXISTS(SELECT value FROM jsonb_array_elements(payload->'rows')
            EXCEPT SELECT value FROM jsonb_array_elements(delta_adoption->'rows'))
   OR EXISTS(SELECT value FROM jsonb_array_elements(payload->'documents')
             EXCEPT SELECT value FROM jsonb_array_elements(delta_adoption->'documents')) THEN
   RAISE EXCEPTION 'DRAFT_DELTA_FIXED_SOURCE_ROWS_DIFFER' USING ERRCODE='23514'; END IF;
 END IF;
"""

def replace_once(text, old, new):
    assert text.count(old)==1, old[:80]
    return text.replace(old,new)

def render(defs):
    cmd=defs['naijue_erp.standard_import_command(jsonb,text,text)']
    cmd=replace_once(cmd,'FUNCTION naijue_erp.standard_import_command(', 'FUNCTION naijue_erp.historical_draft_batch_step(')
    cmd=replace_once(cmd,'DECLARE actor uuid;', 'DECLARE delta_adoption jsonb; actor uuid;')
    # Preserve original idempotency first; validate delta immediately before new mutation.
    cmd=replace_once(cmd," IF command_phase='INITIALIZE' THEN\n  IF payload-ARRAY",PREPARE+"\n IF command_phase='INITIALIZE' THEN\n  IF payload-ARRAY")
    cmd=replace_once(cmd,"payload-ARRAY['mode','baseline_batch_id','expected_sequence','expected','rows','documents']<>'{}' OR payload->'expected_sequence'<>'null'",
        "payload-ARRAY['mode','baseline_batch_id','expected_sequence','expected','rows','documents','delta']<>'{}' OR payload->'expected_sequence'<>'null'")
    cmd=replace_once(cmd,"IF initial_request->'payload'->>'document_batch_id'<>batch::text OR payload->'expected' IS DISTINCT FROM initial_request->'payload'->'expected_documents' THEN RAISE EXCEPTION 'STANDARD_DOCUMENT_PLAN_MISMATCH' USING ERRCODE='23514'; END IF;",
        "IF (SELECT count(*) FROM jsonb_object_keys(payload->'expected'))<>6 OR payload->'expected'->>'IMPORT_BATCH'<>'1' OR EXISTS(SELECT 1 FROM jsonb_each(payload->'expected') e WHERE e.key<>'IMPORT_BATCH' AND (e.value::text)::integer<>(SELECT count(*) FROM jsonb_array_elements(delta_adoption->'rows') x WHERE x->>'entity_type'=e.key)) THEN RAISE EXCEPTION 'DRAFT_DELTA_EXACT_COUNTS_REQUIRED' USING ERRCODE='23514'; END IF;")
    cmd=replace_once(cmd,"ELSE 'FINAL_DOCUMENT_CONVERSION' END,'target_type','IMPORT_BATCH'",
        "ELSE 'FINAL_DOCUMENT_CONVERSION:'||batch::text END,'target_type','IMPORT_BATCH'")
    # This receipt publishes documents without activating a stock baseline.
    # Staging, document receipts and the immutable request retain the real anchor.
    cmd=replace_once(cmd,
        "'baselineBatchId',CASE WHEN command_phase='INITIALIZE' THEN batch ELSE baseline.id END,'documentBatchId',CASE WHEN command_phase='INITIALIZE' THEN payload->>'document_batch_id' ELSE initial_request->'payload'->>'document_batch_id' END",
        "'baselineBatchId',CASE WHEN command_phase='PUBLISH' THEN NULL::uuid ELSE baseline.id END,'documentBatchId',batch")
    stage_insert="""  INSERT INTO naijue_erp.import_batch(id,source_name,source_manifest_ref,source_hash,cutoff_at,mapping_version,inventory_mode,status,checkpoint,created_at)
   VALUES(batch,request->>'namespace',baseline.source_manifest_ref,request->>'package_manifest_sha256',baseline.cutoff_at,'DOCUMENT_CONVERSION_V1','DOCUMENT_CONVERSION','STAGED',cp,transaction_timestamp());"""
    cmd=replace_once(cmd,stage_insert,'  -- Candidate stage is inserted after its real receipt/audit below.')
    insertion=" IF command_phase='DOCUMENTS' AND phase='DOCUMENT_STAGE' THEN\n"+stage_insert+"\n END IF;\n"
    cmd=replace_once(cmd," FOR item IN SELECT value FROM jsonb_array_elements(records) LOOP\n  INSERT INTO naijue_erp.import_record",insertion+" FOR item IN SELECT value FROM jsonb_array_elements(records) LOOP\n  INSERT INTO naijue_erp.import_record")
    conversion=replace_once(defs['naijue_erp.assert_document_conversion_batch(naijue_erp.import_batch,jsonb,text,bool)'],
        "source_key='FINAL_DOCUMENT_CONVERSION'", "source_key=CASE WHEN naijue_erp.historical_draft_batch_context(next_row.id) IS NOT NULL THEN 'FINAL_DOCUMENT_CONVERSION:'||next_row.id::text ELSE 'FINAL_DOCUMENT_CONVERSION' END")
    final_record=replace_once(defs['naijue_erp.validate_import_accounting_final_record_commit()'],
        "ELSE 'FINAL_DOCUMENT_CONVERSION' END)",
        "ELSE CASE WHEN naijue_erp.historical_draft_batch_context(b.id) IS NOT NULL THEN 'FINAL_DOCUMENT_CONVERSION:'||b.id::text ELSE 'FINAL_DOCUMENT_CONVERSION' END END)")
    delegated=[]
    old="""IF a.after_values->>'profile' IS DISTINCT FROM 'STANDARD_IMPORT_SQL_V1'
      OR init_request->'payload'->>'document_batch_id' IS DISTINCT FROM NEW.id::text
      OR init_request->'payload'->'expected_documents' IS DISTINCT FROM NEW.checkpoint->'expected'
      OR init_request->>'namespace' IS DISTINCT FROM NEW.source_name
      OR init_request->>'package_manifest_sha256' IS DISTINCT FROM NEW.source_hash THEN"""
    for signature,body in defs.items():
        if 'STANDARD27_DOCUMENT_INITIAL_PLAN_INVALID' not in body:continue
        delegated.append(replace_once(body,old,"IF naijue_erp.historical_draft_batch_context(NEW.id) IS NULL AND ("+old[3:-5]+") THEN"))
    assert len(delegated)==7
    return ('BEGIN; SET LOCAL ROLE fresh35_owner_20261105_r1;\n'+CONTEXT+'\n'+cmd+';\n'+conversion+';\n'+final_record+';\n'+';\n'.join(delegated)+';\n'
        'REVOKE ALL ON FUNCTION naijue_erp.historical_draft_batch_step(jsonb,text,text) FROM PUBLIC;\n'
        'COMMIT;\n')


def render_publisher(*, login, database, database_oid, postmaster_start, actor, steps_sha256):
    """Compile the allowed batch's name, actor and full request digest into its sole entry."""
    def quote(value):
        return "'" + value.replace("'", "''") + "'"

    return f"""
CREATE FUNCTION naijue_erp.receive_reviewed_historical_draft(steps jsonb, step_index integer, session_token text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,naijue_erp,pg_temp SET TimeZone='UTC'
AS $publish$

BEGIN
 IF session_user <> {quote(login)} OR current_database() <> {quote(database)}
    OR (SELECT oid FROM pg_database WHERE datname=current_database()) <> {int(database_oid)}::oid
    OR pg_postmaster_start_time() IS DISTINCT FROM {quote(postmaster_start)}::timestamptz
    OR inet_server_addr() IS NOT NULL
    OR naijue_erp.standard_import_identity(session_token,'IMPORTER') IS DISTINCT FROM {quote(actor)}::uuid
 THEN RAISE EXCEPTION 'HISTORICAL_DRAFT_TARGET_OR_ACTOR_DENIED' USING ERRCODE='42501'; END IF;
 IF encode(sha256(convert_to(steps::text,'UTF8')),'hex') IS DISTINCT FROM {quote(steps_sha256)}
 THEN RAISE EXCEPTION 'HISTORICAL_DRAFT_UNREVIEWED_BATCH' USING ERRCODE='42501'; END IF;
 IF jsonb_typeof(steps) IS DISTINCT FROM 'array'
    OR jsonb_array_length(steps)<3
    OR step_index IS NULL OR step_index NOT BETWEEN 0 AND jsonb_array_length(steps)-1
 THEN RAISE EXCEPTION 'HISTORICAL_DRAFT_STEP_INVALID' USING ERRCODE='22023'; END IF;
 RETURN naijue_erp.historical_draft_batch_step(
   steps->step_index->1,session_token,
   CASE WHEN step_index=jsonb_array_length(steps)-1 THEN 'PUBLISH' ELSE 'DOCUMENTS' END);
END
$publish$;
REVOKE ALL ON FUNCTION naijue_erp.receive_reviewed_historical_draft(jsonb,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.receive_reviewed_historical_draft(jsonb,integer,text)
  TO erp_unified27_importer_2393dbc6db9581c2;
"""
