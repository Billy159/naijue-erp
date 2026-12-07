import { parseHistoricalSalesHallEvidence, SALES_RETAINED_APPROVAL_MAX_HISTORY, SALES_NATIVE_FACT_MAX_LINES, SALES_NATIVE_FACT_QUERY_BATCH_SIZE, isHistoricalReceiveAmountCorrection, sameSalesLine, sameSalesSettlement, type HistoricalSalesHallEvidence, type SalesRetainedApprovalEvent, type SalesRetainedApprovalHistory, type NativeSalesReferenceFacts, type NativeSalesReferenceMode } from '../../../packages/application/src/sales-domain-rules.ts';
import { requireDomain, entityId, version, businessDate, type SalesDocument, type EntityId, type EntityKind, type Version, type SalesDraft, type SalesLineRow, type SalesHeaderRow, type SalesSettlementRow, type InventoryBalanceRow, type InventoryLedgerRow } from '../../../packages/domain/src/index.ts';
import type { DocumentInventoryAnchor } from '../../../packages/domain/src/document-inventory-effects.ts';
import { readVerifiedPublishedDocumentMigration, readPublishedDocumentInventoryAnchor } from './transfer-unit-of-work.ts';
import { decodeSalesHeader, decodeSalesLine, decodeSalesSettlement, jsonObject, stringValue, versionFromSql, booleanValue, moneyFromSql, runCommandTransaction, decodeSalesHeader as decodeHeader, decodeSalesLine as decodeLine, decodeSalesSettlement as decodeSettlement, moneyToSql, quantityFromSql, versionToSql, type PgClient, type PgPool, type PgQueryResult } from './pg-core.ts';
import type { SalesAction, SalesResult, OperationReceiptRow, SalesAuditRow, SalesCurrentIdentity, SalesTransaction, SalesUnitOfWork, StoredSales } from '../../../packages/application/src/sales-service.ts';
import { CATALOGUE_PRICE_KEYS, type RuntimeDocumentNumberInput, type DocumentSpecificationResolution } from '../../../packages/application/src/shared-primitives.ts';
import { checkedRuntime27CommandCapability, assertRuntimeDocumentNumber, createStandardCatalogue27TransactionProof, insertDocumentAudit, insertDocumentReceipt, loadDocumentActorIdentity, loadDocumentReceiptRow, loadNativeTransferSnapshots, NATIVE_TRANSFER_SNAPSHOT_LIMIT, pgChoice, pgId, pgNullableId, pgStamp, reserveRuntimeDocumentNumber, PostgresPostingBalances, resolveNativeDocumentSpecifications, type Runtime27CommandCapability } from './document-command-helpers.ts';

const captureIdMatch = (column: string, key: string) =>
  `${column}=CASE WHEN (c.capture->>'${key}') COLLATE "C" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (c.capture->>'${key}')::uuid END`;

export const HISTORICAL_SALES_HALL_PROJECTION_SQL = `CASE WHEN h.stock_basis='CUTOFF_HISTORY' THEN (WITH authorized_hall_headers AS (SELECT h.*), hall_migration AS MATERIALIZED (
 SELECT h.id AS document_id,to_jsonb(h)->>'import_batch_id' AS current_batch_id,m.*,r.result_data,r.status AS receipt_status,r.actor_account_id AS receipt_actor,r.completed_at,m.after_values->'header' AS original_header,m.after_values->>'sourceRecordId' AS source_record_id
 FROM authorized_hall_headers h JOIN naijue_erp.audit_change m ON m.object_type='SALES' AND m.object_id=h.id JOIN naijue_erp.operation_receipt r ON r.id=m.operation_id
 WHERE h.stock_basis='CUTOFF_HISTORY' AND m.action='MIGRATE_DOCUMENT' AND r.target_type='SALES' AND r.target_id=h.id AND r.action=m.action
), hall_pointers AS MATERIALIZED (
 SELECT s.*,CASE WHEN left(s.decision_reason,1)='{' AND strpos(s.decision_reason,'"STANDARD_IMPORT_POINTER_V1"')>0 THEN s.decision_reason::jsonb ELSE NULL END AS pointer
 FROM hall_migration m JOIN naijue_erp.import_record s ON s.id=(m.source_record_id)::uuid AND s.import_batch_id::text=m.current_batch_id
), hall_roots AS MATERIALIZED (
 SELECT h.id AS document_id,init_r.id AS root_operation_id,init_a.after_values AS root_values,init_a.xmin AS root_xmin,init_r.xmin AS root_receipt_xmin,init_r.completed_at AS root_completed_at,baseline.id AS baseline_batch_id,init_r.actor_account_id AS root_actor,init_r.result_data->'batched_import_v1' AS root_batch_marker,init_a.after_values->'request'->'payload'->>'schema_declarations_sha256' AS source_profile,
  (known_baseline.mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1' OR init_a.after_values->>'profile'='STANDARD_IMPORT_SQL_V1' OR EXISTS(SELECT 1 FROM hall_pointers p WHERE p.id::text=m.source_record_id AND p.pointer->>'format'='STANDARD_IMPORT_POINTER_V1')) IS TRUE AS standard_family,
  (m.receipt_status='COMMITTED' AND m.receipt_actor=m.actor_account_id AND m.occurred_at=m.completed_at AND m.old_version IS NULL AND m.before_values IS NULL
   AND m.result_data->>'sourceRecordId'=m.source_record_id AND m.result_data->>'salesId'=h.id::text AND m.result_data->>'batchId'=b.id::text
   AND m.result_data->>'exposureDigest'=encode(sha256(convert_to((m.after_values-ARRAY['baseline','sourceRecordId'])::text,'UTF8')),'hex')
   AND m.original_header->>'id'=h.id::text AND m.original_header->>'import_batch_id'=b.id::text AND m.original_header->>'stock_basis'='CUTOFF_HISTORY'
   AND m.result_data->'baseline'=m.after_values->'baseline' AND m.after_values->'baseline'->>'state'='CONFIRMED' AND m.after_values->'baseline'->>'baselineBatchId'=baseline.id::text AND m.after_values->'baseline'->>'baselineManifestSha256'=baseline.source_hash
   AND (m.after_values->'baseline'->>'cutoffAt')::timestamptz=baseline.cutoff_at AND baseline.inventory_mode='CUTOFF_STOCK_BASELINE' AND baseline.mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1'
   AND baseline.status='IMPORTED' AND baseline.source_name=b.source_name AND baseline.source_hash=b.source_hash AND baseline.cutoff_at=b.cutoff_at
   AND init_r.target_type='IMPORT' AND init_r.target_id=baseline.id AND init_r.action='IMPORT_INITIALIZE_CURRENT_ADMIN' AND init_r.status='COMMITTED'
   AND init_a.object_id=init_r.target_id AND init_a.actor_account_id=init_r.actor_account_id AND init_a.occurred_at=init_r.completed_at AND init_a.action=init_r.action
   AND init_r.result_data->>'profile'='STANDARD_IMPORT_SQL_V1' AND init_r.result_data->>'packageManifestSha256'=b.source_hash
   AND init_a.after_values->>'profile'='STANDARD_IMPORT_SQL_V1' AND init_a.after_values->'request'->>'namespace'=b.source_name AND init_a.after_values->'request'->>'package_manifest_sha256'=b.source_hash AND init_a.after_values->'request'->>'batch_id'=baseline.id::text) IS TRUE AS root_verified
 FROM authorized_hall_headers h JOIN naijue_erp.import_batch b ON b.id=h.import_batch_id LEFT JOIN hall_migration m ON m.document_id=h.id
 LEFT JOIN naijue_erp.import_batch known_baseline ON known_baseline.id::text=m.after_values->'baseline'->>'baselineBatchId'
 LEFT JOIN naijue_erp.audit_change init_a ON init_a.object_type='IMPORT' AND init_a.action='IMPORT_INITIALIZE_CURRENT_ADMIN' AND init_a.after_values->'request'->'payload'->>'document_batch_id'=b.id::text
 LEFT JOIN naijue_erp.operation_receipt init_r ON init_r.id=init_a.operation_id LEFT JOIN naijue_erp.import_batch baseline ON baseline.id=init_r.target_id
 WHERE h.stock_basis='CUTOFF_HISTORY' AND b.status='IMPORTED' AND b.inventory_mode='DOCUMENT_CONVERSION' AND b.mapping_version='DOCUMENT_CONVERSION_V1'
), hall_chunks AS MATERIALIZED (
 SELECT a.xmin AS source_audit_xmin,r.xmin AS source_receipt_xmin,a.after_values,a.operation_id,b.id AS source_batch_id,b.source_name AS source_namespace,b.source_hash AS package_manifest_sha256,
  a.object_id AS source_audit_batch,a.actor_account_id AS source_audit_actor,a.occurred_at AS source_occurred_at,a.action AS source_audit_action,
  r.actor_account_id AS source_receipt_actor,r.completed_at AS source_completed_at,r.result_data AS source_receipt_result,r.status AS source_receipt_status,r.action AS source_receipt_action,r.target_type AS source_receipt_type,r.target_id AS source_receipt_batch
 FROM naijue_erp.audit_change a JOIN naijue_erp.operation_receipt r ON r.id=a.operation_id JOIN naijue_erp.import_batch b ON b.id=a.object_id
 WHERE a.operation_id IN(SELECT (pointer->>'operationId')::uuid FROM hall_pointers WHERE pointer->>'format'='STANDARD_IMPORT_POINTER_V1') AND a.object_type='IMPORT' AND a.action='IMPORT_CHUNK' AND b.status='IMPORTED' AND b.inventory_mode='DOCUMENT_CONVERSION' AND b.mapping_version='DOCUMENT_CONVERSION_V1'
), hall_import_records AS MATERIALIZED (
 SELECT item.value AS source_record,a.* FROM hall_chunks a CROSS JOIN LATERAL jsonb_array_elements(a.after_values->'records') item(value)
 WHERE item.value->>'id' IN(SELECT source_record_id FROM hall_migration) AND item.value ? 'historical_hall_evidence'
), hall_source AS (
 SELECT m.*,source.source_audit_xmin,source.source_receipt_xmin,source.source_record,source.source_batch_id,source.source_namespace,source.package_manifest_sha256,source.source_audit_batch,source.source_audit_actor,source.source_occurred_at,source.source_audit_action,source.source_receipt_actor,source.source_completed_at,source.source_receipt_result,source.source_receipt_status,source.source_receipt_action,source.source_receipt_type,source.source_receipt_batch,source.after_values AS source_audit_values,source.operation_id AS source_operation_id,p.pointer,p.source_system AS pointer_namespace,p.status AS pointer_status,p.reviewed_at AS pointer_reviewed_at,p.source_key AS pointer_source_key,p.source_entity_type AS pointer_entity_type,p.source_record_hash AS pointer_hash,p.source_file_ref AS pointer_file_ref,p.target_type AS pointer_target_type,p.target_id AS pointer_target_id
 FROM hall_migration m JOIN hall_pointers p ON p.id::text=m.source_record_id JOIN hall_import_records source ON source.source_batch_id::text=m.current_batch_id AND source.source_record->>'id'=m.source_record_id AND source.operation_id::text=p.pointer->>'operationId'
), hall_capture_proofs AS (
 SELECT s.document_id,c.capture,(roots.root_verified AND roots.source_profile ~ '^[0-9a-f]{64}$' AND jsonb_typeof(c.captures)='object' AND c.captures<>'{}' AND s.source_audit_values->>'phase'='DOCUMENTS'
   AND s.source_receipt_result->>'historicalHallTargetCapturesSha256'=encode(sha256(convert_to(c.captures::text,'UTF8')),'hex')
   AND (WITH eligible_capture_ids AS MATERIALIZED (SELECT DISTINCT x->>'id' AS id FROM jsonb_array_elements(s.source_audit_values->'records') x WHERE x->>'entity_type'='SALES_HEADER' AND x->'historical_hall_evidence'->>'format_version'='HISTORICAL_SALES_HALL_EVIDENCE_V2' AND x->'historical_hall_evidence'->'target_snapshot'->'captured_at'='null'::jsonb AND x->>'id' IS NOT NULL)
     SELECT NOT EXISTS (SELECT k.id FROM jsonb_object_keys(c.captures) k(id) EXCEPT SELECT id FROM eligible_capture_ids) AND NOT EXISTS (SELECT id FROM eligible_capture_ids EXCEPT SELECT k.id FROM jsonb_object_keys(c.captures) k(id)))
   AND jsonb_typeof(c.capture)='object' AND c.capture-ARRAY['warehouse_source_record_id','warehouse_operation_id','input_source_record_hash','warehouse_id','hall_id','version','captured_at']='{}'
   AND c.capture ?& ARRAY['warehouse_source_record_id','warehouse_operation_id','input_source_record_hash','warehouse_id','hall_id','version','captured_at']
   AND c.capture->>'input_source_record_hash'=s.pointer_hash AND c.capture->'warehouse_id'=s.source_record->'historical_hall_evidence'->'target_snapshot'->'warehouse_id' AND c.capture->'hall_id'=s.source_record->'historical_hall_evidence'->'target_snapshot'->'hall_id'
   AND c.capture->'version'=s.source_record->'historical_hall_evidence'->'target_snapshot'->'version' AND c.capture->'warehouse_id'=s.source_record->'fields'->'warehouse_id' AND c.capture->'hall_id'=s.source_record->'fields'->'hall_id'
   AND jsonb_typeof(c.capture->'captured_at')='string' AND (c.capture->>'captured_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$') AND isfinite((c.capture->>'captured_at')::timestamptz) AND (c.capture->>'captured_at')::timestamptz>=roots.root_completed_at
   AND CASE WHEN roots.root_batch_marker IS NOT NULL OR s.source_receipt_result ? 'batched_import_v1' THEN
    roots.root_batch_marker=roots.root_values->'batched_import_v1' AND roots.root_batch_marker->'descriptor'->>'phase'='CORE' AND roots.root_batch_marker->'identity'->>'rootOperationId'=roots.root_operation_id::text AND roots.root_batch_marker->'identity'->>'batchId'=roots.baseline_batch_id::text AND roots.root_batch_marker->'identity'->>'documentBatchId'=s.source_batch_id::text AND roots.root_batch_marker->'identity'->>'packageSha256'=s.package_manifest_sha256 AND roots.root_batch_marker->'identity'->>'namespace'=s.source_namespace AND s.source_audit_actor=roots.root_actor AND s.source_audit_values->'batched_import_v1'=s.source_receipt_result->'batched_import_v1' AND s.source_audit_values->'batched_import_v1'->'identity'=roots.root_batch_marker->'identity' AND s.source_audit_values->'batched_import_v1'->>'controller'=roots.root_batch_marker->>'controller' AND s.source_audit_values->'batched_import_v1'->'descriptor'->>'phase'='HISTORY' AND s.source_audit_values->'request'->>'plan_sha256'=roots.root_values->'request'->>'plan_sha256' AND s.source_audit_values->'request'->>'package_manifest_sha256'=s.package_manifest_sha256 AND s.source_audit_values->'request'->>'cutoff_at'=roots.root_values->'request'->>'cutoff_at'
   ELSE s.source_audit_xmin=roots.root_xmin AND s.source_receipt_xmin=roots.root_xmin AND roots.root_receipt_xmin=roots.root_xmin AND roots.root_xmin::text::bigint=mod((roots.root_values->'whole_package_v2'->>'full_xid')::numeric,4294967296)::bigint END
   AND roots.root_values->'whole_package_v2'->>'root_operation'=roots.root_operation_id::text AND encode(sha256(convert_to(selected_approval.utf8,'UTF8')),'hex')=selected_approval.sha256
   AND EXISTS(SELECT 1 FROM naijue_erp.import_record ms JOIN naijue_erp.audit_change ma ON ${captureIdMatch('ma.operation_id', 'warehouse_operation_id')} JOIN naijue_erp.operation_receipt mr ON mr.id=ma.operation_id
    CROSS JOIN LATERAL (SELECT count(*) AS members,min(mi::text)::jsonb AS item FROM jsonb_array_elements(ma.after_values->'records') mi WHERE mi->>'id'=ms.id::text) master
    CROSS JOIN LATERAL (SELECT count(*) AS members,min(ap::text)::jsonb AS item FROM jsonb_array_elements((selected_approval.utf8::jsonb)->'records') ap WHERE ap->>'target_id'=s.document_id::text) approved
    WHERE ${captureIdMatch('ms.id', 'warehouse_source_record_id')} AND ms.import_batch_id=roots.baseline_batch_id AND ms.source_system=s.source_namespace AND ms.status='IMPORTED' AND ms.reviewed_at=mr.completed_at AND ms.source_entity_type='WAREHOUSE' AND ms.target_type='WAREHOUSE' AND ms.target_id::text=c.capture->>'warehouse_id' AND left(ms.decision_reason,1)='{' AND ms.decision_reason::jsonb=jsonb_build_object('format','STANDARD_IMPORT_POINTER_V1','code','SOURCE_BOUND','operationId',mr.id)
     AND ma.object_type='IMPORT' AND ma.object_id=ms.import_batch_id AND ma.action=mr.action AND mr.target_type='IMPORT' AND mr.target_id=ms.import_batch_id AND mr.status='COMMITTED' AND ma.actor_account_id=mr.actor_account_id AND mr.actor_account_id=s.source_audit_actor AND ma.occurred_at=mr.completed_at
     AND CASE WHEN roots.root_batch_marker IS NOT NULL THEN ma.after_values->'batched_import_v1'=mr.result_data->'batched_import_v1' AND ma.after_values->'batched_import_v1'->'identity'=roots.root_batch_marker->'identity' AND ma.after_values->'batched_import_v1'->>'controller'=roots.root_batch_marker->>'controller' AND ma.after_values->'batched_import_v1'->'descriptor'->>'phase'='MASTER' AND (ma.after_values->'batched_import_v1'->'descriptor'->>'ordinal')::integer<(s.source_audit_values->'batched_import_v1'->'descriptor'->>'ordinal')::integer AND ma.after_values->'request'->>'plan_sha256'=roots.root_values->'request'->>'plan_sha256' AND ma.after_values->'request'->>'cutoff_at'=roots.root_values->'request'->>'cutoff_at' ELSE ma.xmin=roots.root_xmin AND mr.xmin=roots.root_xmin END
     AND ma.after_values->>'profile'='STANDARD_IMPORT_SQL_V1' AND ma.after_values->>'phase'='MASTER' AND mr.result_data->>'profile'='STANDARD_IMPORT_SQL_V1' AND mr.result_data->>'packageManifestSha256'=s.package_manifest_sha256 AND ma.after_values->'request'->>'namespace'=s.source_namespace AND ma.after_values->'request'->>'package_manifest_sha256'=s.package_manifest_sha256 AND ma.after_values->'whole_package_v2'->>'root_operation'=roots.root_operation_id::text AND (ma.after_values->'whole_package_v2'->>'ordinal')::integer<(s.source_audit_values->'whole_package_v2'->>'ordinal')::integer
     AND master.members=1 AND approved.members=1 AND master.item->>'entity_type'='WAREHOUSE' AND master.item->>'target_type'='WAREHOUSE' AND master.item->>'source_key'=ms.source_key AND master.item->>'target_id'=ms.target_id::text AND master.item->>'file_ref'=ms.source_file_ref AND master.item->>'source_hash'=ms.source_record_hash
     AND ms.source_record_hash=encode(sha256(convert_to(jsonb_build_object('source_key',master.item->'source_key','fields',master.item->'fields','source_refs',master.item->'source_refs')::text,'UTF8')),'hex')
     AND master.item->'fields'->'id'=c.capture->'warehouse_id' AND master.item->'fields'->'hall_id'=c.capture->'hall_id' AND master.item->'fields'->'version'=c.capture->'version' AND approved.item->'evidence'=s.source_record->'historical_hall_evidence' AND approved.item->>'source_key'=s.pointer_source_key AND (approved.item->'source_refs') @> (s.source_record->'source_refs') AND (s.source_record->'source_refs') @> (approved.item->'source_refs') AND jsonb_array_length(approved.item->'source_refs')=jsonb_array_length(s.source_record->'source_refs') AND ms.source_key=approved.item->'target_initialization'->>'warehouse_source_key'
     AND (NOT(s.source_record->'historical_hall_evidence' ? 'migration_decision') OR (roots.root_batch_marker IS NOT NULL AND (master.item->'source_refs' @> (s.source_record->'historical_hall_evidence'->'migration_decision'->'source_refs')) IS TRUE)))) IS TRUE AS capture_verified
 FROM hall_source s JOIN hall_roots roots ON roots.document_id=s.document_id
 CROSS JOIN LATERAL (SELECT root_approval.value->>'utf8' AS utf8,root_approval.value->>'sha256' AS sha256 FROM (SELECT roots.root_values#>'{request,payload,historical_hall_approval}' AS value OFFSET 0) root_approval OFFSET 0) selected_approval
 CROSS JOIN LATERAL (SELECT s.source_audit_values->'historical_hall_target_captures' AS captures,s.source_audit_values->'historical_hall_target_captures'->s.source_record_id AS capture) c
 WHERE s.source_record->'historical_hall_evidence'->>'format_version'='HISTORICAL_SALES_HALL_EVIDENCE_V2' AND s.source_record->'historical_hall_evidence'->'target_snapshot'->'captured_at'='null'::jsonb
), hall_proofs AS (
 SELECT s.document_id,jsonb_build_object('evidence',CASE WHEN captured.capture_verified THEN jsonb_set(s.source_record->'historical_hall_evidence','{target_snapshot}',captured.capture-ARRAY['warehouse_source_record_id','warehouse_operation_id','input_source_record_hash']) ELSE s.source_record->'historical_hall_evidence' END,'verified',(
  roots.root_verified AND roots.source_profile ~ '^[0-9a-f]{64}$' AND ((s.source_record->'historical_hall_evidence'->>'format_version'='HISTORICAL_SALES_HALL_EVIDENCE_V1') OR (s.source_record->'historical_hall_evidence'->>'format_version'='HISTORICAL_SALES_HALL_EVIDENCE_V2' AND (s.source_record->'historical_hall_evidence'->'target_snapshot'->'captured_at'<>'null'::jsonb OR captured.capture_verified IS TRUE)))
  AND s.source_audit_values->'whole_package_v2'->>'root_operation'=roots.root_operation_id::text AND s.receipt_status='COMMITTED' AND s.receipt_actor=s.actor_account_id AND s.occurred_at=s.completed_at AND s.old_version IS NULL AND s.before_values IS NULL
  AND s.result_data->>'sourceRecordId'=s.source_record_id AND s.result_data->>'salesId'=s.document_id::text AND s.result_data->>'batchId'=s.source_batch_id::text AND s.result_data->>'exposureDigest'=encode(sha256(convert_to((s.after_values-ARRAY['baseline','sourceRecordId'])::text,'UTF8')),'hex')
  AND s.original_header->>'id'=s.document_id::text AND s.original_header->>'import_batch_id'=s.source_batch_id::text AND s.original_header->>'stock_basis'='CUTOFF_HISTORY'
  AND s.source_receipt_status='COMMITTED' AND s.source_receipt_type='IMPORT' AND s.source_receipt_batch=s.source_batch_id AND s.source_audit_actor=s.source_receipt_actor AND s.source_occurred_at=s.source_completed_at AND s.source_receipt_action=s.source_audit_action
  AND s.pointer=jsonb_build_object('format','STANDARD_IMPORT_POINTER_V1','code','SOURCE_BOUND','operationId',s.source_operation_id) AND s.pointer_status='IMPORTED' AND s.pointer_reviewed_at=s.source_completed_at AND s.pointer_namespace=s.source_namespace
  AND s.pointer_source_key=s.source_record->>'source_key' AND s.pointer_entity_type=s.source_record->>'entity_type' AND s.pointer_hash=s.source_record->>'source_hash' AND s.pointer_file_ref=s.source_record->>'file_ref' AND s.pointer_target_type=s.source_record->>'target_type' AND s.pointer_target_id::text=s.source_record->>'target_id'
  AND s.source_receipt_result->>'profile'='STANDARD_IMPORT_SQL_V1' AND s.source_receipt_result->>'packageManifestSha256'=s.package_manifest_sha256 AND s.source_audit_values->>'profile'='STANDARD_IMPORT_SQL_V1' AND s.source_audit_values->'request'->>'namespace'=s.source_namespace
  AND s.source_record->>'entity_type'='SALES_HEADER' AND s.source_record->>'target_type'='SALES_HEADER' AND s.source_record->>'target_id'=s.document_id::text AND s.source_record->'fields'->>'id'=s.document_id::text AND s.source_record->'fields'->>'stock_basis'='CUTOFF_HISTORY' AND s.source_record->'fields'->>'import_batch_id'=s.source_batch_id::text
  AND to_jsonb(jsonb_populate_record(NULL::naijue_erp.sales_header,s.source_record->'fields'))=to_jsonb(jsonb_populate_record(NULL::naijue_erp.sales_header,s.original_header))
  AND s.source_record->'fields'->'hall_id' IS NOT DISTINCT FROM s.original_header->'hall_id' AND s.source_record->'fields'->'warehouse_id' IS NOT DISTINCT FROM s.original_header->'warehouse_id'
  AND s.source_record->'historical_hall_evidence'->'selected_hall_id' IS NOT DISTINCT FROM s.original_header->'hall_id' AND s.source_record->'historical_hall_evidence'->'warehouse_id' IS NOT DISTINCT FROM s.original_header->'warehouse_id'
  AND jsonb_typeof(s.source_record->'source_refs')='array' AND jsonb_array_length(s.source_record->'source_refs')>0
  AND s.source_record->>'source_hash'=encode(sha256(convert_to((jsonb_build_object('source_key',s.source_record->'source_key','fields',s.source_record->'fields','source_refs',s.source_record->'source_refs')
   || CASE WHEN s.source_record ? 'zero_amount_archive' THEN jsonb_build_object('zero_amount_archive',s.source_record->'zero_amount_archive') ELSE '{}'::jsonb END
   || CASE WHEN s.source_record ? 'explicit_zero_evidence' THEN jsonb_build_object('explicit_zero_evidence',s.source_record->'explicit_zero_evidence') ELSE '{}'::jsonb END
   || jsonb_build_object('historical_hall_evidence',s.source_record->'historical_hall_evidence'))::text,'UTF8')),'hex')) IS TRUE) AS proof
 FROM hall_source s LEFT JOIN hall_roots roots ON roots.document_id=s.document_id LEFT JOIN hall_capture_proofs captured ON captured.document_id=s.document_id
), hall_results AS (
 SELECT document_id,jsonb_agg(proof) AS historical_hall_proofs FROM (
  SELECT document_id,proof FROM hall_proofs UNION ALL SELECT roots.document_id,jsonb_build_object('verified',false,'evidence',NULL) FROM hall_roots roots
  WHERE (roots.source_profile ~ '^[0-9a-f]{64}$' OR (roots.standard_family AND roots.root_verified IS NOT TRUE)) AND NOT EXISTS(SELECT 1 FROM hall_proofs p WHERE p.document_id=roots.document_id)
 ) required_and_present GROUP BY document_id
) SELECT coalesce((SELECT historical_hall_proofs FROM hall_results),'[]'::jsonb)) ELSE '[]'::jsonb END AS historical_hall_proofs`;

export function decodeHistoricalSalesHallProjection(row: Record<string, unknown>): { readonly historicalHallEvidence?: HistoricalSalesHallEvidence; readonly historicalHallDiffersFromCurrent?: boolean } {
  const proofs = row.historical_hall_proofs;
  if (proofs === undefined || proofs === null) return {};
  requireDomain(Array.isArray(proofs) && proofs.length <= 1, 'INVALID_DATABASE_VALUE', 'One sealed historical hall source is required');
  if (proofs.length === 0) return {};
  const proof = proofs[0];
  requireDomain(proof && typeof proof === 'object' && proof.verified === true && row.stock_basis === 'CUTOFF_HISTORY', 'INVALID_DATABASE_VALUE', 'Historical hall source audit and receipt must verify');
  let evidence: HistoricalSalesHallEvidence;
  try { evidence = parseHistoricalSalesHallEvidence(proof.evidence); } catch { requireDomain(false, 'INVALID_DATABASE_VALUE', 'Invalid historical hall observation'); }
  return { historicalHallEvidence: evidence!, historicalHallDiffersFromCurrent: evidence!.selected_hall_id !== row.hall_id || evidence!.warehouse_id !== row.warehouse_id };
}
type Query = (sql: string, values?: unknown[]) => Promise<PgSalesResult>;
const id = <K extends EntityKind>(kind: K, value: unknown): EntityId<K> => entityId(kind, stringValue(value));
const stamp = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const action = (v: unknown): SalesAction => { requireDomain(v === 'SAVE' || v === 'UNAPPROVE' || v === 'APPROVE' || v === 'VOID', 'INVALID_DATABASE_VALUE', 'Invalid retained approval action'); return v; };
function result(v: unknown): SalesResult {
  const r = jsonObject(v); requireDomain(Array.isArray(r.ledgerEntryIds) && (r.status === 'DRAFT' || r.status === 'APPROVED' || r.status === 'VOID'), 'INVALID_DATABASE_VALUE', 'Incomplete committed approval result');
  return { operationId: id('operation', r.operationId), salesId: id('sales', r.salesId), version: versionFromSql(r.version), status: r.status, ledgerEntryIds: r.ledgerEntryIds.map(x => id('ledger', x)) };
}
function decodeSealedSalesMigration(snapshot: Record<string, unknown>, salesId: EntityId<'sales'>): SalesDocument {
  const h = jsonObject(snapshot.header);
  requireDomain(h.id === salesId && h.stock_basis === 'CUTOFF_HISTORY' && Array.isArray(snapshot.lines) && Array.isArray(snapshot.settlements), 'INVALID_BASELINE_ANCHOR', 'Complete same-target historical financial snapshot required');
  const header = decodeSalesHeader({ ...h, unified_staff_columns: Object.hasOwn(h, 'created_by_staff_id') });
  const lines = snapshot.lines.map(v => decodeSalesLine(jsonObject(v))), settlements = snapshot.settlements.map(v => decodeSalesSettlement(jsonObject(v)));
  requireDomain(lines.every(l => l.salesId === salesId) && settlements.every(r => r.salesId === salesId) && new Set(lines.map(l => l.id)).size === lines.length && new Set(settlements.map(r => r.id)).size === settlements.length, 'INVALID_BASELINE_ANCHOR', 'Unique owned sealed rows required');
  return { header, lines, settlements };
}

export async function readSalesRetainedApprovalEvidence(query: Query, salesId: EntityId<'sales'>, expectedVersion: Version, requireMigrationOrigin = false): Promise<Omit<SalesRetainedApprovalHistory, 'assertCurrent'> & { readonly inventoryAnchor?: DocumentInventoryAnchor }> {
  const rows = (await query(`/* sales-retained-approval:history */ SELECT a.id AS audit_id, a.operation_id AS audit_operation_id, a.actor_account_id AS audit_actor,
    a.object_type, a.object_id, a.action AS audit_action, ${stamp('a.occurred_at')} AS occurred_at, a.old_version, a.new_version, a.before_values, a.after_values,
    r.id AS receipt_id, r.actor_account_id AS receipt_actor, r.request_key, r.request_hash, r.action AS receipt_action, r.target_type, r.target_id, r.status AS receipt_status, r.result_data, ${stamp('r.completed_at')} AS completed_at
    FROM naijue_erp.audit_change a LEFT JOIN naijue_erp.operation_receipt r ON r.id=a.operation_id
    WHERE a.object_type='SALES' AND a.object_id=$1::uuid AND a.action<>'MIGRATE_DOCUMENT' AND a.new_version BETWEEN 2 AND $2 ORDER BY a.new_version, a.id LIMIT $3`, [salesId, expectedVersion, SALES_RETAINED_APPROVAL_MAX_HISTORY + 1])).rows;
  requireDomain(rows.length <= SALES_RETAINED_APPROVAL_MAX_HISTORY, 'UNKNOWN_PRICING_FACTS', 'Retained approval history exceeds the finite verification bound');
  const events: SalesRetainedApprovalEvent[] = rows.map(row => {
    requireDomain(row.object_type === 'SALES' && id('sales', row.object_id) === salesId && (row.receipt_id === null || (row.target_type === 'SALES' && id('sales', row.target_id) === salesId && row.receipt_status === 'COMMITTED')), 'INVALID_DATABASE_VALUE', 'Retained audit/receipt target mismatch');
    return {
      audit: { id: id('audit', row.audit_id), operationId: id('operation', row.audit_operation_id), actorAccountId: id('account', row.audit_actor), salesId, action: action(row.audit_action), occurredAt: stringValue(row.occurred_at), oldVersion: versionFromSql(row.old_version), newVersion: versionFromSql(row.new_version), before: jsonObject(row.before_values), after: jsonObject(row.after_values) },
      receipt: row.receipt_id === null ? null : { id: id('operation', row.receipt_id), actorAccountId: id('account', row.receipt_actor), requestKey: stringValue(row.request_key), requestHash: stringValue(row.request_hash), action: action(row.receipt_action), targetSalesId: salesId, status: 'COMMITTED', result: result(row.result_data), completedAt: stringValue(row.completed_at) },
    };
  });
  const start = events[0]?.audit.oldVersion ?? expectedVersion;
  if (start === 1 && !requireMigrationOrigin) return { events };
  const verified = await readVerifiedPublishedDocumentMigration(query, 'SALES', salesId);
  if (!verified) return { events };
  const migrationOrigin = decodeSealedSalesMigration(verified.snapshot, salesId);
  requireDomain(migrationOrigin.header.version === start, 'UNKNOWN_PRICING_FACTS', 'Sealed migration must meet the complete runtime audit prefix');
  return { events, migrationOrigin, inventoryAnchor: verified.anchor };
}
export type NativeSalesFactQuery = (sql: string, values?: unknown[]) => Promise<PgSalesResult>;
export interface NativeCatalogueCompletenessVerifier { assertComplete(context: { readonly productIds: readonly EntityId<"product">[]; readonly query: NativeSalesFactQuery }): Promise<void> }
const unique = <T extends string>(values: readonly T[]): T[] => [...new Set(values)].sort();
const label = (v: unknown): string => { const r = stringValue(v); requireDomain(r.trim().length > 0, "INVALID_DATABASE_VALUE", "Native snapshot label is missing"); return r; };
const amount = (v: unknown) => { if (v === null) return null; const r = moneyFromSql(v); requireDomain(r >= 0n, "INVALID_DATABASE_VALUE", "Native product price is negative"); return r; };
const PRICE_COLUMNS = CATALOGUE_PRICE_KEYS.map(field => `${field}::text`).join(", ");
const one = (rows: readonly Record<string, unknown>[]) => { requireDomain(rows.length === 1, "SALES_REFERENCE_UNAVAILABLE", "Native sales reference is missing or ambiguous"); return rows[0]!; };
function exactMap<K extends EntityKind>(kind: K, rows: readonly Record<string, unknown>[], wanted: readonly EntityId<K>[]): Map<EntityId<K>, Record<string, unknown>> {
  const result = new Map(rows.map(row => [id(kind, row.id), row]));
  requireDomain(rows.length === wanted.length && result.size === wanted.length && wanted.every(v => result.has(v)), "SALES_REFERENCE_UNAVAILABLE", "Native target fact set is incomplete");
  return result;
}

export function checkedNativeSalesFactInput(input: SalesDraft | SalesDocument, mode?: NativeSalesReferenceMode): { readonly document: SalesDraft | SalesDocument; readonly referenceKey: string } {
  const document = structuredClone(input), h = document.header;
  if ("version" in h) version(h.version);
  for (const l of document.lines) requireDomain(typeof l.isCurrent === "boolean", "INVALID_LINE", "Explicit current line flag required");
  const current = document.lines.filter(l => l.isCurrent);
  requireDomain(current.length > 0 && current.length <= SALES_NATIVE_FACT_MAX_LINES && document.settlements.length <= SALES_NATIVE_FACT_MAX_LINES, "NATIVE_SALES_FACTS_TOO_LARGE", "Native fact request exceeds bound");
  id("sales", h.id); if (h.hallId !== null || mode !== "RETAIN_HISTORICAL_UNKNOWN_HALL_SAVE") id("hall", h.hallId);
  id("warehouse", h.warehouseId); id("customer", h.customerId); if (h.salespersonId !== null) id("staff", h.salespersonId);
  const lineIds = new Set<string>(), settlementIds = new Set<string>();
  for (const l of current) { id("salesLine", l.id); id("sku", l.skuId); requireDomain(l.salesId === h.id && !lineIds.has(l.id), "TRANSACTION_SCOPE", "Unique owned sales lines required"); lineIds.add(l.id); if (l.snapshot.barcode !== null) stringValue(l.snapshot.barcode); }
  for (const r of document.settlements) { id("settlement", r.id); id("paymentAccount", r.paymentAccountId); if (r.paymentMethodId !== null) id("paymentMethod", r.paymentMethodId); requireDomain(r.salesId === h.id && !settlementIds.has(r.id), "TRANSACTION_SCOPE", "Unique owned settlements required"); settlementIds.add(r.id); }
  const ordered = (rows: unknown[][]) => rows.map(r => JSON.stringify(r)).sort();
  return { document, referenceKey: JSON.stringify([h.id, "version" in h ? h.version : null, h.hallId, h.warehouseId, h.customerId, h.salespersonId, ordered(current.map(l => [l.id, l.salesId, l.skuId, l.isCurrent, l.snapshot.barcode])), ordered(document.settlements.map(r => [r.id, r.salesId, r.paymentAccountId, r.paymentMethodId]))]) };
}

export class PostgresNativeSalesFacts {
  private readonly query: NativeSalesFactQuery; private readonly checkScope: (salesId: EntityId<"sales">) => void;
  private readonly retained: () => readonly Pick<SalesLineRow, "id" | "skuId" | "snapshot">[]; private readonly verifier: NativeCatalogueCompletenessVerifier["assertComplete"];
  constructor(query: NativeSalesFactQuery, checkScope: (salesId: EntityId<"sales">) => void, retained: () => readonly Pick<SalesLineRow, "id" | "skuId" | "snapshot">[], verifier: NativeCatalogueCompletenessVerifier) {
    this.query = query; this.checkScope = checkScope; this.retained = retained; this.verifier = verifier.assertComplete.bind(verifier);
  }
  private async targets<K extends EntityKind>(kind: K, wanted: readonly EntityId<K>[], columns: string, table: string): Promise<Map<EntityId<K>, Record<string, unknown>>> {
    const rows: Record<string, unknown>[] = [];
    for (let s = 0; s < wanted.length; s += SALES_NATIVE_FACT_QUERY_BATCH_SIZE) {
      const batch = wanted.slice(s, s + SALES_NATIVE_FACT_QUERY_BATCH_SIZE);
      rows.push(...(await this.query(`/* native-sales-facts:${table} */ SELECT ${columns} FROM naijue_erp.${table} WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE`, [[...batch]])).rows);
    }
    return exactMap(kind, rows, wanted);
  }
  async load(input: SalesDraft | SalesDocument, mode?: NativeSalesReferenceMode): Promise<NativeSalesReferenceFacts> {
    const { document } = checkedNativeSalesFactInput(input, mode), h = document.header; this.checkScope(h.id);
    const current = document.lines.filter(l => l.isCurrent);
    requireDomain(one((await this.query("/* native-sales-facts:schema */ SELECT EXISTS (SELECT 1 FROM naijue_erp.schema_migration WHERE version = 10) AS installed")).rows).installed === true, "NATIVE_CATALOGUE_FACTS_UNAVAILABLE", "Sales schema 10 required");
    const hall = h.hallId === null ? null : one((await this.query("/* native-sales-facts:hall */ SELECT id, enabled FROM naijue_erp.hall WHERE id = $1::uuid FOR SHARE", [h.hallId])).rows);
    const warehouse = one((await this.query("/* native-sales-facts:warehouse */ SELECT id, hall_id, enabled FROM naijue_erp.warehouse WHERE id = $1::uuid FOR SHARE", [h.warehouseId])).rows);
    const customer = one((await this.query("/* native-sales-facts:customer */ SELECT id, enabled FROM naijue_erp.customer WHERE id = $1::uuid FOR SHARE", [h.customerId])).rows);
    let salesperson: NativeSalesReferenceFacts["salesperson"] = null;
    if (h.salespersonId !== null) { const row = one((await this.query("/* native-sales-facts:staff */ SELECT id, employment_status FROM naijue_erp.staff WHERE id = $1::uuid FOR SHARE", [h.salespersonId])).rows); salesperson = { id: id("staff", row.id), employmentStatus: stringValue(row.employment_status) }; }
    const accountIds = unique(document.settlements.map(r => id("paymentAccount", r.paymentAccountId)));
    const accountRows = await this.targets("paymentAccount", accountIds, "id, payment_method_id, enabled", "payment_account");
    const methods = await this.targets("paymentMethod", unique([...accountRows.values()].map(r => id("paymentMethod", r.payment_method_id))), "id, enabled", "payment_method");
    const skuIds = unique(current.map(r => r.skuId)), discoveredRows: Record<string, unknown>[] = [];
    for (let s = 0; s < skuIds.length; s += SALES_NATIVE_FACT_QUERY_BATCH_SIZE) discoveredRows.push(...(await this.query("/* native-sales-facts:sku-products */ SELECT id, product_id FROM naijue_erp.sku WHERE id = ANY($1::uuid[]) ORDER BY id", [[...skuIds.slice(s, s + SALES_NATIVE_FACT_QUERY_BATCH_SIZE)]])).rows);
    const discovered = exactMap("sku", discoveredRows, skuIds), productIds = unique([...discovered.values()].map(r => id("product", r.product_id)));
    const products = await this.targets("product", productIds, `id, product_code, name, size_group_id, enabled, ${PRICE_COLUMNS}`, "product");
    const skuRows = await this.targets("sku", skuIds, "id, product_id, color_id, fit_id, size_id, enabled", "sku");
    for (const [skuId, row] of skuRows) requireDomain(row.product_id === discovered.get(skuId)!.product_id, "SALES_REFERENCE_UNAVAILABLE", "SKU association changed");
    const colors = await this.targets("color", unique([...skuRows.values()].map(r => id("color", r.color_id))), "id, name, enabled", "color");
    const fits = await this.targets("fit", unique([...skuRows.values()].map(r => id("fit", r.fit_id))), "id, name, enabled", "fit");
    const sizes = await this.targets("size", unique([...skuRows.values()].map(r => id("size", r.size_id))), "id, name", "size");
    const coordinates = unique([...skuRows.values()].map(r => JSON.stringify([id("sizeGroup", products.get(id("product", r.product_id))!.size_group_id), id("size", r.size_id)])));
    const membership = new Set<string>();
    for (let s = 0; s < coordinates.length; s += SALES_NATIVE_FACT_QUERY_BATCH_SIZE) {
      const batch = coordinates.slice(s, s + SALES_NATIVE_FACT_QUERY_BATCH_SIZE).map(v => JSON.parse(v) as [string, string]);
      for (const row of (await this.query("/* native-sales-facts:membership */ SELECT size_group_id, size_id FROM naijue_erp.size_group_member WHERE (size_group_id, size_id) IN (SELECT * FROM unnest($1::uuid[], $2::uuid[])) ORDER BY size_group_id, size_id FOR SHARE", [batch.map(r => r[0]), batch.map(r => r[1])])).rows) membership.add(JSON.stringify([id("sizeGroup", row.size_group_id), id("size", row.size_id)]));
    }
    requireDomain(membership.size === coordinates.length, "SKU_UNAVAILABLE", "Native SKU size is outside its product group");
    await this.verifier({ productIds: [...productIds], query: this.query }); this.checkScope(h.id);
    const productFacts = [...products].map(([productId, row]) => { for (const f of CATALOGUE_PRICE_KEYS) amount(row[f]); return { id: productId, enabled: booleanValue(row.enabled), referencePrice: amount(row.retail_price), minimumPrice: amount(row.minimum_price) }; });
    const rawCodes = unique(current.flatMap(l => l.snapshot.barcode === null ? [] : [stringValue(l.snapshot.barcode)])), barcodes: NativeSalesReferenceFacts["barcodes"][number][] = [];
    for (let s = 0; s < rawCodes.length; s += SALES_NATIVE_FACT_QUERY_BATCH_SIZE) {
      const batch = rawCodes.slice(s, s + SALES_NATIVE_FACT_QUERY_BATCH_SIZE);
      for (const row of (await this.query('/* native-sales-facts:barcodes */ SELECT barcode, sku_id, enabled FROM naijue_erp.sku_barcode WHERE barcode = ANY($1::text[]) ORDER BY barcode COLLATE "C", id FOR SHARE', [[...batch]])).rows) barcodes.push({ raw: stringValue(row.barcode), skuId: id("sku", row.sku_id), enabled: booleanValue(row.enabled) });
    }
    this.checkScope(h.id);
    return { salesId: h.id, hall: hall ? { id: id("hall", hall.id), enabled: booleanValue(hall.enabled) } : null, warehouse: { id: id("warehouse", warehouse.id), hallId: id("hall", warehouse.hall_id), enabled: booleanValue(warehouse.enabled) }, customer: { id: id("customer", customer.id), enabled: booleanValue(customer.enabled) }, salesperson,
      paymentAccounts: [...accountRows].map(([accountId, row]) => { const methodId = id("paymentMethod", row.payment_method_id); return { id: accountId, enabled: booleanValue(row.enabled), methodId, methodEnabled: booleanValue(methods.get(methodId)!.enabled) }; }),
      skus: [...skuRows].map(([skuId, row]) => { const productId = id("product", row.product_id), product = products.get(productId)!, color = colors.get(id("color", row.color_id))!, fit = fits.get(id("fit", row.fit_id))!, size = sizes.get(id("size", row.size_id))!; return { id: skuId, productId, enabled: booleanValue(row.enabled) && booleanValue(product.enabled) && booleanValue(color.enabled) && booleanValue(fit.enabled), snapshot: { productCode: label(product.product_code), productName: label(product.name), colorName: label(color.name), fitName: label(fit.name), sizeName: label(size.name) } }; }),
      products: productFacts, barcodes, retainedLines: this.retained().map(r => ({ id: r.id, skuId: r.skuId, snapshot: { ...r.snapshot } })) };
  }
}
export type PgSalesResult = PgQueryResult;
export type PgSalesClient = PgClient;
export type PgSalesPool = PgPool;
const HEADER_SELECT = `SELECT id, number, business_type, to_char(business_date, 'YYYY-MM-DD') AS business_date, hall_id, customer_id, salesperson_id, warehouse_id,
  responsible_staff_id, status, version, gross_amount::text, order_discount::text, net_due::text, note, created_by_account_id, created_hall_id,
  ${pgStamp("created_at")} AS created_at, ${pgStamp("updated_at")} AS updated_at, approved_by_account_id, ${pgStamp("approved_at")} AS approved_at, stock_basis,
  to_jsonb(sales_header) ? 'created_by_staff_id' AS unified_staff_columns, to_jsonb(sales_header)->>'created_by_staff_id' AS created_by_staff_id, to_jsonb(sales_header)->>'approved_by_staff_id' AS approved_by_staff_id
  FROM naijue_erp.sales_header WHERE id = $1 FOR UPDATE`;
const LINE_SELECT = `SELECT id, sales_id, line_no, sku_id, quantity::text, reference_price::text, deal_price::text, line_amount::text, allocated_discount::text, is_gift, pricing_rule, discount_tenths, zero_confirmed, product_code_snapshot, product_name_snapshot, color_name_snapshot, fit_name_snapshot, size_name_snapshot, barcode_snapshot, is_current FROM naijue_erp.sales_line WHERE sales_id = $1 ORDER BY line_no, id`;
const SETTLEMENT_SELECT = `SELECT id, sales_id, line_no, payment_account_id, payment_method_id_snapshot, direction, amount::text FROM naijue_erp.sales_settlement WHERE sales_id = $1 ORDER BY line_no, id`;
function decodeResult(value: unknown): SalesResult {
  const row = jsonObject(value); requireDomain(Array.isArray(row.ledgerEntryIds), "INVALID_DATABASE_VALUE", "Receipt ledger identities must be an array");
  return { operationId: pgId("operation", row.operationId), salesId: pgId("sales", row.salesId), version: versionFromSql(row.version), status: pgChoice(row.status, ["DRAFT", "APPROVED", "VOID"]), ledgerEntryIds: row.ledgerEntryIds.map(v => pgId("ledger", v)) };
}

export class PostgresSalesUnitOfWork implements SalesUnitOfWork {
  private readonly pool: PgSalesPool;
  private readonly runtime27: Runtime27CommandCapability;
  constructor(pool: PgSalesPool, options: { readonly runtime27: Runtime27CommandCapability }) {
    this.pool = pool; this.runtime27 = checkedRuntime27CommandCapability(options.runtime27);
  }
  async transaction<T>(work: (tx: SalesTransaction) => Promise<T>): Promise<T> {
    let tx: PostgresSalesTransaction | undefined;
    return runCommandTransaction(this.pool, this.runtime27, async client => {
      tx = new PostgresSalesTransaction(client, this.pool, this.runtime27);
      const schema = await client.query(`/* sales:current-schema */ SELECT EXISTS (SELECT 1 FROM naijue_erp.schema_migration WHERE version = 10) AS current_sales_schema_ready`);
      requireDomain(schema.rows.length === 1 && schema.rows[0]!.current_sales_schema_ready === true, "SALES_SCHEMA_NOT_READY", "The current sales writer requires reviewed schema version 10");
      const result = await work(tx); tx.assertPostingComplete(); tx.close(); return result;
    }, { onError: () => tx?.close() });
  }
}

class PostgresSalesTransaction implements SalesTransaction {
  private active = true; private retainedApprovalGeneration = 0; private balancesLocked = false; private anchorRead = false; private anchor: DocumentInventoryAnchor | undefined;
  private receiptActor: EntityId<"account"> | undefined; private receiptKey: string | undefined; private identityLoaded = false; private identity: SalesCurrentIdentity | undefined;
  private referenceGeneration = 0; private factsCache: { readonly key: string; readonly value: NativeSalesReferenceFacts } | undefined; private snapshotsCache: { readonly key: string; readonly value: ReadonlyMap<EntityId<"sku">, SalesLineRow["snapshot"]> } | undefined;
  private specificationResolved = false; private specificationResolving = false;
  private sales: { readonly id: EntityId<"sales">; readonly version: Version | null; readonly stockBasis: StoredSales["stockBasis"]; readonly firstHistoricalDraft?: SalesHeaderRow; readonly historicalReferences?: Pick<SalesHeaderRow, "hallId" | "warehouseId">; readonly creation?: Pick<SalesHeaderRow, "createdByAccountId" | "createdByStaffId" | "createdHallId" | "createdAt"> } | undefined;
  private readonly previousLines = new Map<string, SalesLineRow>(); private readonly previousSettlements = new Map<EntityId<"settlement">, SalesSettlementRow>();
  private readonly client: PgSalesClient; private readonly pool: PgSalesPool; private readonly runtime27: Runtime27CommandCapability;
  private readonly balances: PostgresPostingBalances; private readonly standardCatalogue: ReturnType<typeof createStandardCatalogue27TransactionProof>; private readonly nativeFacts: PostgresNativeSalesFacts; private readonly specificationNativeFacts: PostgresNativeSalesFacts;

  constructor(client: PgSalesClient, pool: PgSalesPool, runtime27: Runtime27CommandCapability) {
    this.client = client; this.pool = pool; this.runtime27 = runtime27;
    const assertActive = () => requireDomain(this.active, 'TRANSACTION_CLOSED', 'Transaction closed');
    this.standardCatalogue = createStandardCatalogue27TransactionProof(client, runtime27, assertActive);
    this.balances = PostgresPostingBalances.forRuntime27(client, runtime27, assertActive);
    const retained = () => [...this.previousLines.values()].filter(l => l.isCurrent).map(l => ({ id: l.id, skuId: l.skuId, snapshot: l.snapshot }));
    this.nativeFacts = new PostgresNativeSalesFacts(this.standardCatalogue.query, salesId => requireDomain(this.active && this.receiptActor !== undefined && this.sales?.id === salesId, "TRANSACTION_SCOPE", "Native facts require bound sales target"), retained, this.standardCatalogue.verifier);
    this.specificationNativeFacts = new PostgresNativeSalesFacts(this.standardCatalogue.query, salesId => requireDomain(this.active && this.specificationResolved && this.receiptActor !== undefined && this.sales?.id === salesId, 'TRANSACTION_SCOPE', 'Native proposal facts require resolved SAVE target'), retained, this.standardCatalogue.verifier);
  }
  private invalidateReferenceReads(): void { this.referenceGeneration++; this.factsCache = undefined; this.snapshotsCache = undefined; }
  private referenceScopeKey(): string { return JSON.stringify([this.receiptActor, this.receiptKey, this.sales?.id, this.sales?.version, this.sales?.stockBasis, this.specificationResolved, this.referenceGeneration, [...this.previousLines.values()].filter(l => l.isCurrent).map(l => [l.id, l.skuId, l.snapshot]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))]); }
  assertPostingComplete(): void { requireDomain(this.active, "TRANSACTION_CLOSED", "Posting completion requires active transaction"); this.balances.assertLiveComplete(); }
  close(): void { this.active = false; this.invalidateReferenceReads(); }
  private query(text: string, values: unknown[] = []): Promise<PgSalesResult> { requireDomain(this.active, "TRANSACTION_CLOSED", "Transaction handle closed"); return this.client.query(text, values); }

  async resolveDocumentSkus(input: DocumentSpecificationResolution): Promise<readonly EntityId<'sku'>[]> {
    await this.assertOrdinaryOrigin();
    const bound = () => requireDomain(this.active && input.scope.kind === 'SALES' && input.scope.actor.accountId === this.receiptActor && input.scope.documentId === this.sales?.id, 'TRANSACTION_SCOPE', 'Specification append requires original bound sales SAVE');
    bound(); await this.getCurrentSalesIdentity(input.scope.actor.accountId); this.invalidateReferenceReads();
    if (input.selections.every(s => typeof s.skuId === 'string' && s.spec === undefined)) {
      try { requireDomain(input.selections.length > 0 && input.selections.length <= 20000, 'INVALID_LINES', 'Bounded SKU selections required'); const ids = input.selections.map(s => entityId('sku', s.skuId!)); await this.standardCatalogue.assertExistingSkus(ids); bound(); return ids; }
      finally { this.invalidateReferenceReads(); }
    }
    requireDomain(!this.specificationResolving, "TRANSACTION_SCOPE", "One original specification resolution at a time");
    this.specificationResolving = true;
    try { const ids = await resolveNativeDocumentSpecifications({ pool: this.pool, client: this.client, runtime: this.runtime27, catalogue: this.standardCatalogue, assertBound: bound }, input); bound(); this.specificationResolved = true; return ids; }
    finally { this.specificationResolving = false; this.invalidateReferenceReads(); }
  }
  private assertNumberScope(input: RuntimeDocumentNumberInput): void { requireDomain(this.active && input.kind === "SALES" && input.actorAccountId === this.receiptActor && this.sales?.id === input.documentId && this.sales.version === null, "TRANSACTION_SCOPE", "Number allocation requires new sales target"); }
  async reserveRuntimeDocumentNumber(input: RuntimeDocumentNumberInput): Promise<string> { this.assertNumberScope(input); const n = await reserveRuntimeDocumentNumber((s, v) => this.query(s, v), input); this.assertNumberScope(input); return n; }
  async assertRuntimeDocumentNumber(input: RuntimeDocumentNumberInput & { readonly number: string }): Promise<void> { this.assertNumberScope(input); await assertRuntimeDocumentNumber((s, v) => this.query(s, v), input); this.assertNumberScope(input); }

  async getCurrentSalesReferenceFacts(input: SalesDraft | SalesDocument, mode?: NativeSalesReferenceMode): Promise<NativeSalesReferenceFacts> {
    const check = (salesId: EntityId<"sales">) => requireDomain(this.active && !this.specificationResolving && this.receiptActor !== undefined && this.sales?.id === salesId, "TRANSACTION_SCOPE", "Native facts require bound sales target");
    check(input.header.id);
    if (mode === "RETAIN_HISTORICAL_UNKNOWN_HALL_SAVE") requireDomain(this.sales!.stockBasis === "CUTOFF_HISTORY" && this.sales!.historicalReferences?.hallId === null && input.header.hallId === null && input.header.warehouseId === this.sales!.historicalReferences.warehouseId, "TRANSACTION_SCOPE", "Unknown hall facts require locked historical hall/warehouse");
    const { document, referenceKey } = checkedNativeSalesFactInput(input, mode);
    await this.getCurrentSalesIdentity(this.receiptActor!); check(document.header.id);
    await this.standardCatalogue.assertExistingSkus(document.lines.filter(l => l.isCurrent).map(l => l.skuId));
    const scope = this.referenceScopeKey(), key = JSON.stringify([scope, referenceKey]);
    if (this.factsCache?.key === key) return this.factsCache.value;
    const value = await (this.specificationResolved ? this.specificationNativeFacts : this.nativeFacts).load(document, mode);
    check(document.header.id); requireDomain(this.referenceScopeKey() === scope, "TRANSACTION_SCOPE", "Native facts changed during read");
    this.factsCache = { key, value }; return value;
  }
  async getCurrentSalesSnapshots(skuIds: readonly EntityId<"sku">[]): Promise<ReadonlyMap<EntityId<"sku">, SalesLineRow["snapshot"]>> {
    const check = () => requireDomain(this.active && !this.specificationResolving && this.receiptActor !== undefined && this.sales !== undefined, "TRANSACTION_SCOPE", "Native snapshots require bound sales target");
    check(); const ids = [...new Set(skuIds.map(v => entityId("sku", v)))].sort();
    requireDomain(ids.length > 0 && ids.length <= NATIVE_TRANSFER_SNAPSHOT_LIMIT, "INVALID_LINES", "Bounded SKU selection required");
    await this.getCurrentSalesIdentity(this.receiptActor!); check(); await this.standardCatalogue.assertExistingSkus(ids);
    const scope = this.referenceScopeKey(), key = JSON.stringify([scope, ids]);
    if (this.snapshotsCache?.key === key) return new Map(this.snapshotsCache.value);
    const value = await loadNativeTransferSnapshots((s, v) => this.query(s, v), ids);
    check(); requireDomain(this.referenceScopeKey() === scope, "TRANSACTION_SCOPE", "Native snapshots changed during read");
    this.snapshotsCache = { key, value: new Map(value) }; return new Map(value);
  }
  async getCurrentSalesIdentity(accountId: EntityId<"account">): Promise<SalesCurrentIdentity | undefined> {
    const check = () => requireDomain(this.active && this.receiptActor === accountId && this.sales !== undefined, "TRANSACTION_SCOPE", "Bind receipt actor and sales target first");
    check(); if (this.identityLoaded) return this.identity;
    this.identity = await loadDocumentActorIdentity((s, v) => this.query(s, v), "sales-authorization", accountId, check);
    this.identityLoaded = true; return this.identity;
  }
  async getReceipt(actorId: EntityId<"account">, requestKey: string): Promise<OperationReceiptRow | undefined> {
    const identity = JSON.stringify([actorId, requestKey]);
    requireDomain(this.receiptKey === undefined || this.receiptKey === identity, "TRANSACTION_SCOPE", "One command receipt key per transaction");
    this.receiptKey = identity;
    const row = await loadDocumentReceiptRow((s, v) => this.query(s, v), actorId, requestKey, "SALES");
    requireDomain(this.active, "TRANSACTION_CLOSED", "Transaction handle closed"); this.receiptActor = actorId;
    if (!row) return undefined;
    return { id: pgId("operation", row.id), actorAccountId: pgId("account", row.actor_account_id), requestKey: stringValue(row.request_key), requestHash: stringValue(row.request_hash), action: pgChoice(row.action, ["SAVE", "APPROVE", "UNAPPROVE", "VOID"]), targetSalesId: pgId("sales", row.target_id), status: pgChoice(row.status, ["COMMITTED"]), result: decodeResult(row.result_data), completedAt: stringValue(row.completed_at) };
  }
  async getSales(salesId: EntityId<"sales">): Promise<StoredSales | undefined> {
    requireDomain(this.sales === undefined, "TRANSACTION_SCOPE", "Load a single sales target once per command transaction");
    await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`naijue:sales:${salesId}`]);
    const row = (await this.query(HEADER_SELECT, [salesId])).rows[0];
    if (!row) { this.sales = { id: salesId, version: null, stockBasis: "RUNTIME_LEDGER" }; return undefined; }
    const header = decodeHeader(row), stockBasis = pgChoice(row.stock_basis, ["RUNTIME_LEDGER", "CUTOFF_HISTORY"]);
    this.sales = { id: salesId, version: header.version, stockBasis,
      ...(stockBasis === "CUTOFF_HISTORY" ? { historicalReferences: { hallId: header.hallId, warehouseId: header.warehouseId } } : {}),
      ...(stockBasis === "CUTOFF_HISTORY" && header.status === "DRAFT" && header.version >= 2 ? { firstHistoricalDraft: { ...header } } : {}),
      creation: { createdByAccountId: header.createdByAccountId, ...(header.createdByStaffId === undefined ? {} : { createdByStaffId: header.createdByStaffId }), createdHallId: header.createdHallId, createdAt: header.createdAt } };
    const lines = (await this.query(LINE_SELECT, [salesId])).rows.map(decodeLine);
    const settlements = (await this.query(SETTLEMENT_SELECT, [salesId])).rows.map(decodeSettlement);
    for (const l of lines) this.previousLines.set(l.id, structuredClone(l));
    for (const s of settlements) this.previousSettlements.set(s.id, structuredClone(s));
    return { document: { header, lines, settlements }, stockBasis };
  }
  async putRuntimeSales(document: SalesDocument): Promise<void> {
    requireDomain(this.active, "TRANSACTION_CLOSED", "Transaction handle closed");
    const h = document.header, loaded = this.sales;
    requireDomain(loaded?.id === h.id, "TRANSACTION_SCOPE", "Document must be read before it is written");
    this.retainedApprovalGeneration++; await this.assertOrdinaryOrigin();
    requireDomain(h.version === (loaded.version === null ? 1 : loaded.version + 1), "VERSION_CONFLICT", "Document write must advance loaded version once");
    requireDomain(loaded.creation ? h.createdByAccountId === loaded.creation.createdByAccountId && (h.createdByStaffId ?? null) === (loaded.creation.createdByStaffId ?? null) && h.createdHallId === loaded.creation.createdHallId && h.createdAt === loaded.creation.createdAt : this.receiptActor !== undefined && h.createdByAccountId === this.receiptActor, "IMMUTABLE_CREATION_FACTS", "Sales creation facts invalid");
    if (h.responsibleStaffId !== null) requireDomain((await this.query("/* document:responsible-staff */ SELECT id FROM naijue_erp.staff WHERE id=$1::uuid FOR SHARE", [h.responsibleStaffId])).rows.length === 1, "RESPONSIBLE_STAFF_UNAVAILABLE", "Responsible employee does not exist");
    const values: unknown[] = [h.id, h.number, h.businessType, h.businessDate, h.hallId, h.customerId, h.salespersonId, h.warehouseId, h.status, versionToSql(h.version), moneyToSql(h.grossAmount), moneyToSql(h.orderDiscount), moneyToSql(h.netDue), h.note, h.createdByAccountId, h.createdHallId, h.createdAt, h.updatedAt, h.approvedByAccountId, h.approvedAt, h.responsibleStaffId];
    const columns = "id, number, business_type, business_date, hall_id, customer_id, salesperson_id, warehouse_id, status, version, gross_amount, order_discount, net_due, note, created_by_account_id, created_hall_id, created_at, updated_at, approved_by_account_id, approved_at, responsible_staff_id";
    const result = loaded.version === null
      ? await this.query(`INSERT INTO naijue_erp.sales_header (${columns}, stock_basis) VALUES (${values.map((_, i) => `$${i + 1}`).join(", ")}, 'RUNTIME_LEDGER') ON CONFLICT (id) DO NOTHING`, values)
      : await this.query(`UPDATE naijue_erp.sales_header SET ${columns.split(", ").slice(1).map((f, i) => `${f} = $${i + 2}`).join(", ")} WHERE id = $1 AND version = $22 AND stock_basis = '${loaded.stockBasis}'`, [...values, versionToSql(loaded.version)]);
    requireDomain(result.rowCount === 1, "VERSION_CONFLICT", "Document compare-and-swap failed");
    const changedLines = document.lines.filter(l => { requireDomain(l.salesId === h.id, "FOREIGN_LINE_ID", "Line belongs to another document"); const p = this.previousLines.get(l.id); return !p || !sameSalesLine(p, l); });
    const freedIds = changedLines.filter(l => this.previousLines.get(l.id)?.isCurrent).map(l => l.id);
    if (freedIds.length > 0) await this.query("UPDATE naijue_erp.sales_line SET is_current = false WHERE sales_id = $1 AND id = ANY($2::uuid[]) AND is_current", [h.id, freedIds]);
    const lineCols = ["id", "sales_id", "line_no", "sku_id", "quantity", "reference_price", "deal_price", "line_amount", "allocated_discount", "is_gift", "product_code_snapshot", "product_name_snapshot", "color_name_snapshot", "fit_name_snapshot", "size_name_snapshot", "barcode_snapshot", "is_current", "pricing_rule", "discount_tenths", "zero_confirmed"];
    for (const l of changedLines) {
      const s = l.snapshot;
      const lv = [l.id, l.salesId, l.lineNo, l.skuId, l.quantity.toString(), l.referencePrice === null ? null : moneyToSql(l.referencePrice), moneyToSql(l.dealPrice), moneyToSql(l.lineAmount), l.allocatedDiscount === null ? null : moneyToSql(l.allocatedDiscount), l.isGift, s.productCode, s.productName, s.colorName, s.fitName, s.sizeName, s.barcode, l.isCurrent, l.pricingRule, l.discountTenths, l.zeroConfirmed];
      const written = await this.query(`INSERT INTO naijue_erp.sales_line (${lineCols.join(", ")}) VALUES (${lv.map((_, i) => `$${i + 1}`).join(", ")}) ON CONFLICT (id) DO UPDATE SET ${lineCols.slice(2).map(c => `${c} = EXCLUDED.${c}`).join(", ")} WHERE sales_line.sales_id = EXCLUDED.sales_id`, lv);
      requireDomain(written.rowCount === 1, "FOREIGN_LINE_ID", "Retained line identity cannot move between documents");
    }
    const amountOnly = h.status === "DRAFT" && loaded.firstHistoricalDraft !== undefined && this.anchor?.snapshot.header.status === "APPROVED" && this.anchor.snapshot.header.version === 1 && isHistoricalReceiveAmountCorrection({ header: loaded.firstHistoricalDraft, lines: [...this.previousLines.values()], settlements: [...this.previousSettlements.values()] }, document);
    const nextSettlementIds = new Set(document.settlements.map(r => r.id)), removed = [...this.previousSettlements.keys()].filter(s => !nextSettlementIds.has(s));
    if (removed.length > 0) await this.query("DELETE FROM naijue_erp.sales_settlement WHERE sales_id = $1 AND id = ANY($2::uuid[])", [h.id, removed]);
    for (const row of document.settlements) {
      requireDomain(row.salesId === h.id, "FOREIGN_SETTLEMENT_ID", "Settlement belongs to another document");
      const prev = this.previousSettlements.get(row.id); if (prev && sameSalesSettlement(prev, row)) continue;
      requireDomain(typeof row.paymentMethodId === "string", "INVALID_SETTLEMENT_REFERENCE", "Runtime settlement requires explicit payment method");
      if (prev?.paymentAccountId === row.paymentAccountId) requireDomain(prev.paymentMethodId === row.paymentMethodId, "IMMUTABLE_SETTLEMENT_METHOD", "Original method of retained settlement is immutable");
      if (amountOnly && prev) {
        requireDomain((await this.query(`UPDATE naijue_erp.sales_settlement SET amount = $3 WHERE id = $1 AND sales_id = $2 AND payment_account_id = $4 AND payment_method_id_snapshot = $5 AND direction = 'RECEIVE' AND line_no = $6 AND amount = $7`, [row.id, h.id, moneyToSql(row.amount), row.paymentAccountId, row.paymentMethodId, row.lineNo, moneyToSql(prev.amount)])).rowCount === 1, "INVALID_SETTLEMENT_REFERENCE", "Retained settlement mismatch");
        continue;
      }
      const written = await this.query(`INSERT INTO naijue_erp.sales_settlement (id, sales_id, line_no, payment_account_id, direction, amount, account_name_snapshot, method_name_snapshot, payment_method_id_snapshot)
        SELECT $1, $2, $3, pa.id, $5, $6, pa.name, pm.name, pm.id FROM naijue_erp.payment_account pa JOIN naijue_erp.payment_method pm ON pm.id = pa.payment_method_id WHERE pa.id = $4 AND pm.id = $7::uuid
        ON CONFLICT (id) DO UPDATE SET line_no = EXCLUDED.line_no, payment_account_id = EXCLUDED.payment_account_id, direction = EXCLUDED.direction, amount = EXCLUDED.amount,
        account_name_snapshot = CASE WHEN sales_settlement.payment_account_id = EXCLUDED.payment_account_id THEN sales_settlement.account_name_snapshot ELSE EXCLUDED.account_name_snapshot END,
        method_name_snapshot = CASE WHEN sales_settlement.payment_account_id = EXCLUDED.payment_account_id THEN sales_settlement.method_name_snapshot ELSE EXCLUDED.method_name_snapshot END,
        payment_method_id_snapshot = CASE WHEN sales_settlement.payment_account_id = EXCLUDED.payment_account_id THEN sales_settlement.payment_method_id_snapshot ELSE EXCLUDED.payment_method_id_snapshot END WHERE sales_settlement.sales_id = EXCLUDED.sales_id`,
      [row.id, row.salesId, row.lineNo, row.paymentAccountId, row.direction, moneyToSql(row.amount), row.paymentMethodId]);
      requireDomain(written.rowCount === 1, "INVALID_SETTLEMENT_REFERENCE", "Settlement identity or payment account reference is invalid");
    }
  }
  async getDocumentInventoryAnchor(kind: 'SALES' | 'TRANSFER', documentId: EntityId<'sales'> | EntityId<'transfer'>): Promise<DocumentInventoryAnchor | undefined> {
    requireDomain(this.active && kind === 'SALES' && this.sales?.id === documentId, 'TRANSACTION_SCOPE', 'Anchor must belong to loaded ordinary sales');
    if (!this.anchorRead) { this.anchor = await readPublishedDocumentInventoryAnchor((s, v) => this.query(s, v), kind, documentId); requireDomain(this.active, 'TRANSACTION_CLOSED', 'Transaction closed'); this.anchorRead = true; }
    return structuredClone(this.anchor);
  }
  private async assertOrdinaryOrigin(): Promise<void> {
    requireDomain(this.active && this.sales, 'TRANSACTION_SCOPE', 'Load ordinary sales first');
    if (this.sales.stockBasis === 'CUTOFF_HISTORY') requireDomain(await this.getDocumentInventoryAnchor('SALES', this.sales.id), 'MISSING_POSTING_PROVENANCE', 'Converted ordinary sales require sealed migration anchor');
  }
  async lockBalances(keys: readonly { readonly warehouseId: EntityId<'warehouse'>; readonly skuId: EntityId<'sku'> }[]): Promise<void> { requireDomain(this.active && this.sales && !this.balancesLocked && keys.length > 0, 'TRANSACTION_SCOPE', 'Lock posting set once'); this.balancesLocked = true; await this.assertOrdinaryOrigin(); await this.balances.lock(keys); }
  async getBalance(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<InventoryBalanceRow | undefined> { requireDomain(this.active && this.sales && this.balancesLocked, "TRANSACTION_SCOPE", "Lock posting set first"); return this.balances.get(warehouseId, skuId); }
  async assertAbsentBalanceIsPublishedZero(warehouseId: EntityId<"warehouse">, skuId: EntityId<"sku">): Promise<void> { requireDomain(this.active && this.sales && this.balancesLocked, "TRANSACTION_SCOPE", "Lock posting set first"); await this.assertOrdinaryOrigin(); await this.balances.assertZero(warehouseId, skuId); }
  async putBalance(row: InventoryBalanceRow): Promise<void> { await this.balances.put(row); }
  async getRetainedSalesApprovalHistory(salesId: EntityId<"sales">, expectedVersion: Version, requireMigrationOrigin = false): Promise<SalesRetainedApprovalHistory> {
    const gen = this.retainedApprovalGeneration;
    const check = () => requireDomain(this.active && this.receiptActor !== undefined && this.receiptKey !== undefined && this.sales?.id === salesId && this.sales.version === expectedVersion && gen === this.retainedApprovalGeneration, "TRANSACTION_SCOPE", "Retained approval scope mismatch");
    check(); const history = await readSalesRetainedApprovalEvidence((s, v) => this.query(s, v), salesId, expectedVersion, requireMigrationOrigin); check();
    if (history.inventoryAnchor) { this.anchor = history.inventoryAnchor; this.anchorRead = true; }
    return Object.freeze({ events: history.events, ...(history.migrationOrigin ? { migrationOrigin: history.migrationOrigin } : {}), assertCurrent: check });
  }
  async listSalesLedger(salesId: EntityId<"sales">): Promise<readonly InventoryLedgerRow[]> {
    requireDomain(this.sales?.id === salesId, "TRANSACTION_SCOPE", "Ledger must belong to loaded document");
    return (await this.query(`SELECT l.id, l.operation_id, l.event_kind, l.warehouse_id, l.sku_id, l.quantity_delta::text, sl.sales_id, l.source_sales_line_id AS sales_line_id, l.source_document_version, l.reverses_entry_id, to_jsonb(l)->>'baseline_anchor_operation_id' AS baseline_anchor_operation_id, to_char(l.business_date, 'YYYY-MM-DD') AS business_date, ${pgStamp("l.posted_at")} AS posted_at FROM naijue_erp.inventory_ledger l JOIN naijue_erp.sales_line sl ON sl.id = l.source_sales_line_id WHERE sl.sales_id = $1 ORDER BY l.source_document_version, l.id`, [salesId])).rows.map(row => ({
      id: pgId("ledger", row.id), operationId: pgId("operation", row.operation_id), eventKind: pgChoice(row.event_kind, ["APPROVE", "UNAPPROVE"]), warehouseId: pgId("warehouse", row.warehouse_id), skuId: pgId("sku", row.sku_id), quantityDelta: quantityFromSql(row.quantity_delta),
      source: { kind: "SALES", salesId: pgId("sales", row.sales_id), salesLineId: pgId("salesLine", row.sales_line_id), endpoint: "SALES_WAREHOUSE" }, sourceDocumentVersion: versionFromSql(row.source_document_version), reversesEntryId: pgNullableId("ledger", row.reverses_entry_id),
      ...(row.baseline_anchor_operation_id === undefined ? {} : { baselineAnchorOperationId: pgNullableId("operation", row.baseline_anchor_operation_id) }), businessDate: businessDate(stringValue(row.business_date)), postedAt: stringValue(row.posted_at),
    }));
  }
  async appendLedger(input: InventoryLedgerRow): Promise<void> {
    const row = structuredClone(input); requireDomain(row.source.kind === "SALES" && row.source.salesId === this.sales?.id, "TRANSACTION_SCOPE", "Sales adapter persists only sales effects");
    await this.assertOrdinaryOrigin();
    if (row.baselineAnchorOperationId != null) requireDomain(this.anchor?.receipt.id === row.baselineAnchorOperationId, 'INVALID_BASELINE_ANCHOR', 'First reversal must reference migration anchor');
    const t = this.balances.prepareLiveAppend(row);
    const written = await this.query(`INSERT INTO naijue_erp.inventory_ledger (id, operation_id, event_kind, warehouse_id, sku_id, quantity_delta, source_sales_line_id, endpoint, source_document_version, reverses_entry_id, business_date, posted_at, quantity_before, quantity_after${row.baselineAnchorOperationId == null ? '' : ', baseline_anchor_operation_id'}) VALUES ($1,$2,$3,$4,$5,$6,$7,'SALES_WAREHOUSE',$8,$9,$10,$11,$12::bigint,$13::bigint${row.baselineAnchorOperationId == null ? '' : ',$14::uuid'})`,
      [row.id, row.operationId, row.eventKind, row.warehouseId, row.skuId, row.quantityDelta.toString(), row.source.salesLineId, versionToSql(row.sourceDocumentVersion), row.reversesEntryId, row.businessDate, row.postedAt, t.quantityBefore.toString(), t.quantityAfter.toString(), ...(row.baselineAnchorOperationId == null ? [] : [row.baselineAnchorOperationId])]);
    requireDomain(written.rowCount === 1, "INVENTORY_INTEGRITY_FAILED", "Exact native inventory effect was not appended");
    this.balances.didAppendLive(t);
  }
  async appendAudit(row: SalesAuditRow): Promise<void> {
    requireDomain(row.salesId === this.sales?.id, "TRANSACTION_SCOPE", "Audit must belong to command target");
    await insertDocumentAudit((s, v) => this.query(s, v), "SALES", row.salesId, row);
  }
  async insertReceipt(row: OperationReceiptRow): Promise<void> {
    requireDomain(this.receiptKey === JSON.stringify([row.actorAccountId, row.requestKey]) && row.targetSalesId === this.sales?.id, "TRANSACTION_SCOPE", "Receipt must match locked actor/key and document");
    await insertDocumentReceipt((s, v) => this.query(s, v), "SALES", row.targetSalesId, row);
  }
}
