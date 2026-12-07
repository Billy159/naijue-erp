-- Idempotent migration: Stocktake (库存盘点单) schema, number sequence,
-- operation receipt / audit / inventory ledger constraints, triggers, RLS and runtime grants.
-- Extends 0007_purchase_orders.sql without modifying any Purchase Order behavior.

BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE TABLE IF NOT EXISTS naijue_erp.stocktake_header (
    id uuid NOT NULL,
    number text NOT NULL,
    warehouse_id uuid NOT NULL,
    business_date date NOT NULL,
    status text NOT NULL DEFAULT 'DRAFT'::text,
    responsible_staff_id uuid,
    total_book_quantity bigint NOT NULL DEFAULT 0,
    total_counted_quantity bigint NOT NULL DEFAULT 0,
    total_variance_quantity bigint NOT NULL DEFAULT 0,
    notes text NOT NULL DEFAULT ''::text,
    version integer NOT NULL DEFAULT 1,
    created_by_account_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    updated_at timestamp with time zone NOT NULL DEFAULT now(),
    approved_by_account_id uuid,
    approved_at timestamp with time zone,
    approved_seq bigint,
    CONSTRAINT stocktake_header_pkey PRIMARY KEY (id),
    CONSTRAINT stocktake_header_number_key UNIQUE (number),
    CONSTRAINT stocktake_header_number_check CHECK (length(btrim(number)) > 0),
    CONSTRAINT stocktake_header_status_check CHECK (status = ANY (ARRAY['DRAFT'::text, 'APPROVED'::text, 'VOID'::text])),
    CONSTRAINT stocktake_header_version_check CHECK (version > 0),
    CONSTRAINT stocktake_header_approval_state CHECK (status = 'APPROVED'::text OR (approved_by_account_id IS NULL AND approved_at IS NULL AND approved_seq IS NULL)),
    CONSTRAINT stocktake_header_warehouse_id_fkey FOREIGN KEY (warehouse_id) REFERENCES naijue_erp.warehouse(id),
    CONSTRAINT stocktake_header_responsible_staff_id_fkey FOREIGN KEY (responsible_staff_id) REFERENCES naijue_erp.staff(id),
    CONSTRAINT stocktake_header_created_by_account_id_fkey FOREIGN KEY (created_by_account_id) REFERENCES naijue_erp.user_account(id),
    CONSTRAINT stocktake_header_approved_by_account_id_fkey FOREIGN KEY (approved_by_account_id) REFERENCES naijue_erp.user_account(id)
);
CREATE INDEX IF NOT EXISTS stocktake_header_wh_date_idx ON naijue_erp.stocktake_header (warehouse_id, business_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS stocktake_header_status_date_idx ON naijue_erp.stocktake_header (status, business_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS naijue_erp.stocktake_line (
    id uuid NOT NULL,
    stocktake_id uuid NOT NULL,
    line_no integer NOT NULL,
    sku_id uuid NOT NULL,
    book_quantity bigint NOT NULL,
    book_stocktake_seq bigint NOT NULL DEFAULT 0,
    counted_quantity bigint NOT NULL,
    variance_quantity bigint NOT NULL,
    notes text NOT NULL DEFAULT ''::text,
    is_current boolean NOT NULL DEFAULT true,
    version integer NOT NULL DEFAULT 1,
    CONSTRAINT stocktake_line_pkey PRIMARY KEY (id),
    CONSTRAINT stocktake_line_line_no_check CHECK (line_no > 0),
    CONSTRAINT stocktake_line_counted_check CHECK (counted_quantity >= 0),
    CONSTRAINT stocktake_line_book_seq_check CHECK (book_stocktake_seq >= 0),
    CONSTRAINT stocktake_line_variance_check CHECK ((counted_quantity::numeric - book_quantity::numeric) = variance_quantity::numeric),
    CONSTRAINT stocktake_line_stocktake_id_fkey FOREIGN KEY (stocktake_id) REFERENCES naijue_erp.stocktake_header(id) ON DELETE CASCADE,
    CONSTRAINT stocktake_line_sku_id_fkey FOREIGN KEY (sku_id) REFERENCES naijue_erp.sku(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS stocktake_line_current_line_no_idx ON naijue_erp.stocktake_line (stocktake_id, line_no) WHERE is_current;
CREATE UNIQUE INDEX IF NOT EXISTS stocktake_line_current_sku_idx ON naijue_erp.stocktake_line (stocktake_id, sku_id) WHERE is_current;
CREATE INDEX IF NOT EXISTS stocktake_line_stocktake_idx ON naijue_erp.stocktake_line (stocktake_id, is_current, line_no);

CREATE SEQUENCE IF NOT EXISTS naijue_erp.stocktake_number_seq START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;
CREATE SEQUENCE IF NOT EXISTS naijue_erp.stocktake_approve_seq START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;

ALTER TABLE naijue_erp.operation_receipt
    ADD COLUMN IF NOT EXISTS target_stocktake_id uuid GENERATED ALWAYS AS (CASE WHEN target_type = 'STOCKTAKE'::text THEN target_id ELSE NULL::uuid END) STORED;
ALTER TABLE naijue_erp.operation_receipt DROP CONSTRAINT IF EXISTS operation_receipt_target_stocktake_id_fkey;
ALTER TABLE naijue_erp.operation_receipt ADD CONSTRAINT operation_receipt_target_stocktake_id_fkey
    FOREIGN KEY (target_stocktake_id) REFERENCES naijue_erp.stocktake_header(id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE naijue_erp.operation_receipt DROP CONSTRAINT IF EXISTS receipt_target_kind;
ALTER TABLE naijue_erp.operation_receipt ADD CONSTRAINT receipt_target_kind CHECK (
    (((((target_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text, 'STOCKTAKE'::text, 'CUSTOMER'::text, 'SUPPLIER'::text, 'IMPORT'::text]))
        OR (target_type = ANY ('{PRODUCT,CATEGORY,COLOR,FIT,HALL,WAREHOUSE,STAFF,ACCOUNT,PAYMENT_METHOD,PAYMENT_ACCOUNT}'::text[]))) IS TRUE)
        OR (target_type = ANY (ARRAY['HISTORY_SALES'::text, 'HISTORY_TRANSFER'::text]))) IS TRUE)
);

ALTER TABLE naijue_erp.operation_receipt DROP CONSTRAINT IF EXISTS receipt_action_by_kind;
ALTER TABLE naijue_erp.operation_receipt ADD CONSTRAINT receipt_action_by_kind CHECK (
    (((((((
        CASE
            WHEN (target_type = ANY (ARRAY['HISTORY_SALES'::text, 'HISTORY_TRANSFER'::text])) THEN (action = 'HISTORY_REVISE'::text)
            ELSE (((
                CASE
                    WHEN (target_type = ANY ('{PRODUCT,CATEGORY,COLOR,FIT,HALL,WAREHOUSE,STAFF,ACCOUNT,PAYMENT_METHOD,PAYMENT_ACCOUNT}'::text[]))
                        THEN naijue_erp.maintenance_action_allowed(target_type, action)
                    ELSE (((target_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text, 'STOCKTAKE'::text])) AND (action = ANY (ARRAY['SAVE'::text, 'APPROVE'::text, 'UNAPPROVE'::text, 'VOID'::text])))
                        OR ((target_type = ANY (ARRAY['CUSTOMER'::text, 'SUPPLIER'::text])) AND (action = ANY (ARRAY['CREATE'::text, 'EDIT'::text, 'DISABLE'::text, 'RESTORE'::text])))
                        OR ((target_type = 'IMPORT'::text) AND (action = ANY (ARRAY['IMPORT_STAGE'::text, 'IMPORT_CHUNK'::text, 'IMPORT_PUBLISH'::text]))))
                END IS TRUE)
                OR ((target_type = 'IMPORT'::text) AND (action = ANY (ARRAY['IMPORT_CORE_STAGE'::text, 'IMPORT_BIND_FULL_SOURCE'::text])))) IS TRUE)
        END IS TRUE)
        OR ((target_type = 'IMPORT'::text) AND (action = 'IMPORT_INITIALIZE_BARCODE_SCHEMES'::text))) IS TRUE)
        OR ((target_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text])) AND (action = 'MIGRATE_DOCUMENT'::text))) IS TRUE)
        OR ((target_type = 'IMPORT'::text) AND (action = 'IMPORT_INITIALIZE_CURRENT_ADMIN'::text))) IS TRUE)
);

ALTER TABLE naijue_erp.operation_receipt DROP CONSTRAINT IF EXISTS receipt_result_by_kind;
ALTER TABLE naijue_erp.operation_receipt ADD CONSTRAINT receipt_result_by_kind CHECK ((
CASE
    WHEN ((target_type = 'IMPORT'::text) AND ((result_data ->> 'profile'::text) = 'STANDARD_IMPORT_SQL_V1'::text)) THEN ((action = ANY (ARRAY['IMPORT_INITIALIZE_CURRENT_ADMIN'::text, 'IMPORT_STAGE'::text, 'IMPORT_CHUNK'::text, 'IMPORT_PUBLISH'::text])) AND (jsonb_typeof(result_data) = 'object'::text) AND (result_data ?& ARRAY['profile'::text, 'operationId'::text, 'batchId'::text, 'sequence'::text, 'cursor'::text, 'status'::text, 'ledgerEntryIds'::text, 'sourceRecordIds'::text, 'phase'::text, 'planSha256'::text, 'packageManifestSha256'::text, 'baselineBatchId'::text, 'documentBatchId'::text]) AND ((((result_data - ARRAY['profile'::text, 'operationId'::text, 'batchId'::text, 'sequence'::text, 'cursor'::text, 'status'::text, 'ledgerEntryIds'::text, 'sourceRecordIds'::text, 'phase'::text, 'planSha256'::text, 'packageManifestSha256'::text, 'baselineBatchId'::text, 'documentBatchId'::text]) - 'historicalHallTargetCapturesSha256'::text) - 'batched_import_v1'::text) = '{}'::jsonb) AND ((NOT (result_data ? 'historicalHallTargetCapturesSha256'::text)) OR ((action = 'IMPORT_CHUNK'::text) AND ((result_data ->> 'phase'::text) = 'DOCUMENTS'::text) AND (jsonb_typeof((result_data -> 'historicalHallTargetCapturesSha256'::text)) = 'string'::text) AND ((result_data ->> 'historicalHallTargetCapturesSha256'::text) ~ '^[0-9a-f]{64}$'::text))) AND ((NOT (result_data ? 'batched_import_v1'::text)) OR ((jsonb_typeof((result_data -> 'batched_import_v1'::text)) = 'object'::text) AND ((result_data -> 'batched_import_v1'::text) ?& ARRAY['identity'::text, 'descriptor'::text, 'full_xid'::text, 'controller'::text]) AND (((result_data -> 'batched_import_v1'::text) - ARRAY['identity'::text, 'descriptor'::text, 'full_xid'::text, 'controller'::text]) = '{}'::jsonb) AND (jsonb_typeof(((result_data -> 'batched_import_v1'::text) -> 'identity'::text)) = 'object'::text) AND (((result_data -> 'batched_import_v1'::text) -> 'identity'::text) ?& ARRAY['rootOperationId'::text, 'batchId'::text, 'documentBatchId'::text, 'packageSha256'::text, 'planSha256'::text, 'namespace'::text, 'cutoffAt'::text]) AND ((((result_data -> 'batched_import_v1'::text) -> 'identity'::text) - ARRAY['rootOperationId'::text, 'batchId'::text, 'documentBatchId'::text, 'packageSha256'::text, 'planSha256'::text, 'namespace'::text, 'cutoffAt'::text]) = '{}'::jsonb) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'identity'::text) -> 'rootOperationId'::text)) = 'string'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'identity'::text) -> 'batchId'::text)) = 'string'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'identity'::text) -> 'documentBatchId'::text)) = 'string'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'identity'::text) -> 'packageSha256'::text)) = 'string'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'identity'::text) -> 'planSha256'::text)) = 'string'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'identity'::text) -> 'namespace'::text)) = 'string'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'identity'::text) -> 'cutoffAt'::text)) = 'string'::text) AND (jsonb_typeof(((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text)) = 'object'::text) AND (((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) ?& ARRAY['phase'::text, 'first'::text, 'last'::text, 'rows'::text, 'bytes'::text, 'ordinal'::text, 'subBatchId'::text, 'predecessor'::text, 'descriptorSha256'::text, 'firstOperationId'::text, 'lastOperationId'::text, 'previousLastOperationId'::text, 'previousDescriptorSha256'::text]) AND ((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) - ARRAY['phase'::text, 'first'::text, 'last'::text, 'rows'::text, 'bytes'::text, 'ordinal'::text, 'subBatchId'::text, 'predecessor'::text, 'descriptorSha256'::text, 'firstOperationId'::text, 'lastOperationId'::text, 'previousLastOperationId'::text, 'previousDescriptorSha256'::text]) = '{}'::jsonb) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'phase'::text)) = 'string'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'subBatchId'::text)) = 'string'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'descriptorSha256'::text)) = 'string'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'firstOperationId'::text)) = 'string'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'lastOperationId'::text)) = 'string'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'first'::text)) = 'number'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'last'::text)) = 'number'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'rows'::text)) = 'number'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'bytes'::text)) = 'number'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'ordinal'::text)) = 'number'::text) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'predecessor'::text)) = ANY (ARRAY['string'::text, 'null'::text])) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'previousLastOperationId'::text)) = ANY (ARRAY['string'::text, 'null'::text])) AND (jsonb_typeof((((result_data -> 'batched_import_v1'::text) -> 'descriptor'::text) -> 'previousDescriptorSha256'::text)) = ANY (ARRAY['string'::text, 'null'::text])) AND (jsonb_typeof(((result_data -> 'batched_import_v1'::text) -> 'full_xid'::text)) = 'string'::text) AND (((result_data -> 'batched_import_v1'::text) ->> 'full_xid'::text) ~ '^[0-9]+$'::text) AND (jsonb_typeof(((result_data -> 'batched_import_v1'::text) -> 'controller'::text)) = 'string'::text) AND (length(((result_data -> 'batched_import_v1'::text) ->> 'controller'::text)) > 0))) AND ((result_data ->> 'operationId'::text) = (id)::text) AND ((result_data ->> 'batchId'::text) = (target_id)::text) AND ((result_data ->> 'sequence'::text) ~ '^[0-9]+$'::text) AND ((result_data ->> 'cursor'::text) ~ '^[0-9]+$'::text) AND ((result_data ->> 'status'::text) = ANY (ARRAY['STAGED'::text, 'VALIDATING'::text, 'IMPORTED'::text])) AND (jsonb_typeof((result_data -> 'ledgerEntryIds'::text)) = 'array'::text) AND (jsonb_typeof((result_data -> 'sourceRecordIds'::text)) = 'array'::text) AND ((result_data ->> 'phase'::text) = ANY (ARRAY['INITIALIZE'::text, 'MASTER'::text, 'KEYS'::text, 'BASELINE_SEAL'::text, 'DOCUMENT_STAGE'::text, 'DOCUMENTS'::text, 'DOCUMENT_PUBLISH'::text])) AND ((result_data ->> 'planSha256'::text) ~ '^[0-9a-f]{64}$'::text) AND ((result_data ->> 'packageManifestSha256'::text) ~ '^[0-9a-f]{64}$'::text))
    ELSE (
    CASE
        WHEN (target_type = ANY (ARRAY['HISTORY_SALES'::text, 'HISTORY_TRANSFER'::text])) THEN ((jsonb_typeof(result_data) = 'object'::text) AND (result_data ?& ARRAY['operationId'::text, 'dataset'::text, 'kind'::text, 'documentId'::text, 'revisionId'::text, 'version'::text, 'ledgerEntryIds'::text]) AND ((result_data - ARRAY['operationId'::text, 'dataset'::text, 'kind'::text, 'documentId'::text, 'revisionId'::text, 'version'::text, 'ledgerEntryIds'::text]) = '{}'::jsonb) AND ((result_data ->> 'operationId'::text) = (id)::text) AND ((result_data ->> 'dataset'::text) = 'HISTORY'::text) AND ((result_data ->> 'kind'::text) = CASE target_type WHEN 'HISTORY_SALES'::text THEN 'sales'::text ELSE 'transfers'::text END) AND ((result_data ->> 'documentId'::text) = (target_id)::text) AND (jsonb_typeof((result_data -> 'revisionId'::text)) = 'string'::text) AND ((result_data ->> 'revisionId'::text) ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'::text) AND (jsonb_typeof((result_data -> 'version'::text)) = 'number'::text) AND ((result_data ->> 'version'::text) ~ '^[1-9][0-9]*$'::text) AND ((((result_data ->> 'version'::text))::numeric >= (2)::numeric) AND (((result_data ->> 'version'::text))::numeric <= (2147483647)::numeric)) AND (jsonb_typeof((result_data -> 'ledgerEntryIds'::text)) = 'array'::text))
        ELSE (
        CASE
            WHEN ((target_type = 'CATEGORY'::text) AND (action = ANY (ARRAY['REORDER'::text, 'UNDO_REORDER'::text]))) THEN ((jsonb_typeof(result_data) = 'object'::text) AND (result_data ?& ARRAY['operationId'::text, 'kind'::text, 'targetId'::text, 'version'::text, 'order'::text]) AND ((result_data - ARRAY['operationId'::text, 'kind'::text, 'targetId'::text, 'version'::text, 'order'::text]) = '{}'::jsonb) AND (jsonb_typeof((result_data -> 'operationId'::text)) = 'string'::text) AND ((result_data ->> 'operationId'::text) = (id)::text) AND ((result_data ->> 'kind'::text) = 'CATEGORY'::text) AND (jsonb_typeof((result_data -> 'targetId'::text)) = 'string'::text) AND ((result_data ->> 'targetId'::text) = (target_id)::text) AND (jsonb_typeof((result_data -> 'version'::text)) = 'number'::text) AND ((result_data ->> 'version'::text) ~ '^[1-9][0-9]*$'::text) AND (jsonb_typeof((result_data -> 'order'::text)) = 'object'::text) AND ((result_data -> 'order'::text) ?& ARRAY['parentId'::text, 'undoOfOperationId'::text, 'members'::text]) AND (((result_data -> 'order'::text) - ARRAY['parentId'::text, 'undoOfOperationId'::text, 'members'::text]) = '{}'::jsonb) AND (jsonb_typeof(((result_data -> 'order'::text) -> 'members'::text)) = 'array'::text))
            ELSE (
            CASE
                WHEN ((target_type = 'IMPORT'::text) AND (action = ANY (ARRAY['IMPORT_CORE_STAGE'::text, 'IMPORT_BIND_FULL_SOURCE'::text]))) THEN ((jsonb_typeof(result_data) = 'object'::text) AND (result_data ?& ARRAY['operationId'::text, 'batchId'::text, 'sequence'::text, 'cursor'::text, 'status'::text, 'ledgerEntryIds'::text, 'phase'::text, 'coreSourceDigest'::text, 'coreCounts'::text]) AND ((result_data - ARRAY['operationId'::text, 'batchId'::text, 'sequence'::text, 'cursor'::text, 'status'::text, 'ledgerEntryIds'::text, 'phase'::text, 'coreSourceDigest'::text, 'coreCounts'::text]) = '{}'::jsonb) AND ((result_data ->> 'operationId'::text) = (id)::text) AND ((result_data ->> 'batchId'::text) = (target_id)::text) AND (jsonb_typeof((result_data -> 'sequence'::text)) = 'number'::text) AND ((result_data ->> 'sequence'::text) ~ '^[1-9][0-9]*$'::text) AND (jsonb_typeof((result_data -> 'cursor'::text)) = 'number'::text) AND ((result_data ->> 'cursor'::text) ~ '^[0-9]+$'::text) AND ((result_data ->> 'status'::text) = 'STAGED'::text) AND ((result_data -> 'ledgerEntryIds'::text) = '[]'::jsonb) AND ((result_data ->> 'phase'::text) = CASE action WHEN 'IMPORT_CORE_STAGE'::text THEN 'CORE_INITIALIZED_V1'::text ELSE 'FULL_SOURCE_BOUND_V1'::text END) AND ((result_data ->> 'coreSourceDigest'::text) ~ '^[a-f0-9]{64}$'::text) AND ((result_data -> 'coreCounts'::text) = '{"HALL": 22, "STAFF": 49, "CUSTOMER": 22, "WAREHOUSE": 22, "USER_ACCOUNT": 49}'::jsonb))
                ELSE (
                CASE
                    WHEN (target_type = ANY ('{PRODUCT,CATEGORY,COLOR,FIT,HALL,WAREHOUSE,STAFF,ACCOUNT,PAYMENT_METHOD,PAYMENT_ACCOUNT}'::text[])) THEN ((jsonb_typeof(result_data) = 'object'::text) AND (result_data ?& ARRAY['operationId'::text, 'kind'::text, 'targetId'::text, 'version'::text]) AND ((result_data - ARRAY['operationId'::text, 'kind'::text, 'targetId'::text, 'version'::text]) = '{}'::jsonb) AND (jsonb_typeof((result_data -> 'operationId'::text)) = 'string'::text) AND ((result_data ->> 'operationId'::text) = (id)::text) AND (jsonb_typeof((result_data -> 'kind'::text)) = 'string'::text) AND ((result_data ->> 'kind'::text) = target_type) AND (jsonb_typeof((result_data -> 'targetId'::text)) = 'string'::text) AND ((result_data ->> 'targetId'::text) = (target_id)::text) AND (jsonb_typeof((result_data -> 'version'::text)) = 'number'::text) AND ((result_data ->> 'version'::text) ~ '^[1-9][0-9]*$'::text))
                    ELSE (
                    CASE
                        WHEN (target_type = 'IMPORT'::text) THEN ((jsonb_typeof(result_data) = 'object'::text) AND ((result_data - ARRAY['operationId'::text, 'batchId'::text, 'sequence'::text, 'cursor'::text, 'status'::text, 'ledgerEntryIds'::text]) = '{}'::jsonb) AND (result_data ?& ARRAY['operationId'::text, 'batchId'::text, 'sequence'::text, 'cursor'::text, 'status'::text, 'ledgerEntryIds'::text]) AND ((result_data ->> 'operationId'::text) = (id)::text) AND ((result_data ->> 'batchId'::text) = (target_id)::text) AND ((result_data ->> 'sequence'::text) ~ '^[0-9]+$'::text) AND ((result_data ->> 'cursor'::text) ~ '^[0-9]+$'::text) AND (jsonb_typeof((result_data -> 'ledgerEntryIds'::text)) = 'array'::text) AND ((result_data ->> 'status'::text) = ANY (ARRAY['STAGED'::text, 'VALIDATING'::text, 'IMPORTED'::text])))
                        ELSE (((jsonb_typeof(result_data) = 'object'::text) AND
                        CASE
                            WHEN (target_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text, 'STOCKTAKE'::text])) THEN ((result_data ?& ARRAY['operationId'::text, 'version'::text, 'status'::text, 'ledgerEntryIds'::text]) AND (jsonb_typeof((result_data -> 'operationId'::text)) = 'string'::text) AND (NOT ((result_data ->> 'operationId'::text) IS DISTINCT FROM (id)::text)) AND (jsonb_typeof((result_data -> 'version'::text)) = 'number'::text) AND ((result_data ->> 'version'::text) ~ '^[1-9][0-9]*$'::text) AND (jsonb_typeof((result_data -> 'status'::text)) = 'string'::text) AND ((result_data ->> 'status'::text) = ANY (ARRAY['DRAFT'::text, 'APPROVED'::text, 'VOID'::text])) AND (jsonb_typeof((result_data -> 'ledgerEntryIds'::text)) = 'array'::text) AND
                            CASE target_type
                                WHEN 'SALES'::text THEN ((result_data ? 'salesId'::text) AND (NOT (result_data ? 'transferId'::text)) AND (NOT (result_data ? 'purchaseId'::text)) AND (NOT (result_data ? 'stocktakeId'::text)) AND (jsonb_typeof((result_data -> 'salesId'::text)) = 'string'::text) AND (NOT ((result_data ->> 'salesId'::text) IS DISTINCT FROM (target_id)::text)))
                                WHEN 'TRANSFER'::text THEN ((result_data ? 'transferId'::text) AND (NOT (result_data ? 'salesId'::text)) AND (NOT (result_data ? 'purchaseId'::text)) AND (NOT (result_data ? 'stocktakeId'::text)) AND (jsonb_typeof((result_data -> 'transferId'::text)) = 'string'::text) AND (NOT ((result_data ->> 'transferId'::text) IS DISTINCT FROM (target_id)::text)))
                                WHEN 'PURCHASE'::text THEN ((result_data ? 'purchaseId'::text) AND (NOT (result_data ? 'salesId'::text)) AND (NOT (result_data ? 'transferId'::text)) AND (NOT (result_data ? 'stocktakeId'::text)) AND (jsonb_typeof((result_data -> 'purchaseId'::text)) = 'string'::text) AND (NOT ((result_data ->> 'purchaseId'::text) IS DISTINCT FROM (target_id)::text)))
                                WHEN 'STOCKTAKE'::text THEN ((result_data ? 'stocktakeId'::text) AND (NOT (result_data ? 'salesId'::text)) AND (NOT (result_data ? 'transferId'::text)) AND (NOT (result_data ? 'purchaseId'::text)) AND (jsonb_typeof((result_data -> 'stocktakeId'::text)) = 'string'::text) AND (NOT ((result_data ->> 'stocktakeId'::text) IS DISTINCT FROM (target_id)::text)))
                                ELSE false
                            END)
                            ELSE ((result_data ?& ARRAY['operationId'::text, 'kind'::text, 'partyId'::text, 'version'::text, 'code'::text, 'enabled'::text]) AND ((result_data - ARRAY['operationId'::text, 'kind'::text, 'partyId'::text, 'version'::text, 'code'::text, 'enabled'::text]) = '{}'::jsonb) AND (jsonb_typeof((result_data -> 'operationId'::text)) = 'string'::text) AND ((result_data ->> 'operationId'::text) = (id)::text) AND (jsonb_typeof((result_data -> 'kind'::text)) = 'string'::text) AND ((result_data ->> 'kind'::text) = target_type) AND (jsonb_typeof((result_data -> 'partyId'::text)) = 'string'::text) AND ((result_data ->> 'partyId'::text) = (target_id)::text) AND (jsonb_typeof((result_data -> 'version'::text)) = 'number'::text) AND ((result_data ->> 'version'::text) ~ '^[1-9][0-9]*$'::text) AND (jsonb_typeof((result_data -> 'code'::text)) = 'string'::text) AND (length(btrim((result_data ->> 'code'::text))) > 0) AND (jsonb_typeof((result_data -> 'enabled'::text)) = 'boolean'::text))
                        END) IS TRUE)
                    END IS TRUE)
                END IS TRUE)
            END IS TRUE)
        END IS TRUE)
    END IS TRUE)
END IS TRUE));

ALTER TABLE naijue_erp.audit_change
    ADD COLUMN IF NOT EXISTS object_stocktake_id uuid GENERATED ALWAYS AS (CASE WHEN object_type = 'STOCKTAKE'::text THEN object_id ELSE NULL::uuid END) STORED;
ALTER TABLE naijue_erp.audit_change DROP CONSTRAINT IF EXISTS audit_change_object_stocktake_id_fkey;
ALTER TABLE naijue_erp.audit_change ADD CONSTRAINT audit_change_object_stocktake_id_fkey
    FOREIGN KEY (object_stocktake_id) REFERENCES naijue_erp.stocktake_header(id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE naijue_erp.audit_change DROP CONSTRAINT IF EXISTS audit_object_kind;
ALTER TABLE naijue_erp.audit_change ADD CONSTRAINT audit_object_kind CHECK (
    (((((object_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text, 'STOCKTAKE'::text, 'CUSTOMER'::text, 'SUPPLIER'::text, 'IMPORT'::text]))
        OR (object_type = ANY ('{PRODUCT,CATEGORY,COLOR,FIT,HALL,WAREHOUSE,STAFF,ACCOUNT,PAYMENT_METHOD,PAYMENT_ACCOUNT}'::text[]))) IS TRUE)
        OR (object_type = ANY (ARRAY['HISTORY_SALES'::text, 'HISTORY_TRANSFER'::text]))) IS TRUE)
);

ALTER TABLE naijue_erp.audit_change DROP CONSTRAINT IF EXISTS audit_action_by_kind;
ALTER TABLE naijue_erp.audit_change ADD CONSTRAINT audit_action_by_kind CHECK (
    (((((((
        CASE
            WHEN (object_type = ANY (ARRAY['HISTORY_SALES'::text, 'HISTORY_TRANSFER'::text])) THEN (action = 'HISTORY_REVISE'::text)
            ELSE (((
                CASE
                    WHEN (object_type = ANY ('{PRODUCT,CATEGORY,COLOR,FIT,HALL,WAREHOUSE,STAFF,ACCOUNT,PAYMENT_METHOD,PAYMENT_ACCOUNT}'::text[]))
                        THEN naijue_erp.maintenance_action_allowed(object_type, action)
                    ELSE (((object_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text, 'STOCKTAKE'::text])) AND (action = ANY (ARRAY['SAVE'::text, 'APPROVE'::text, 'UNAPPROVE'::text, 'VOID'::text])))
                        OR ((object_type = ANY (ARRAY['CUSTOMER'::text, 'SUPPLIER'::text])) AND (action = ANY (ARRAY['CREATE'::text, 'EDIT'::text, 'DISABLE'::text, 'RESTORE'::text])))
                        OR ((object_type = 'IMPORT'::text) AND (action = ANY (ARRAY['IMPORT_STAGE'::text, 'IMPORT_CHUNK'::text, 'IMPORT_PUBLISH'::text]))))
                END IS TRUE)
                OR ((object_type = 'IMPORT'::text) AND (action = ANY (ARRAY['IMPORT_CORE_STAGE'::text, 'IMPORT_BIND_FULL_SOURCE'::text])))) IS TRUE)
        END IS TRUE)
        OR ((object_type = 'IMPORT'::text) AND (action = 'IMPORT_INITIALIZE_BARCODE_SCHEMES'::text))) IS TRUE)
        OR ((object_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text])) AND (action = 'MIGRATE_DOCUMENT'::text))) IS TRUE)
        OR ((object_type = 'IMPORT'::text) AND (action = 'IMPORT_INITIALIZE_CURRENT_ADMIN'::text))) IS TRUE)
);

ALTER TABLE naijue_erp.inventory_ledger ADD COLUMN IF NOT EXISTS source_stocktake_line_id uuid;
ALTER TABLE naijue_erp.inventory_ledger DROP CONSTRAINT IF EXISTS inventory_ledger_source_stocktake_line_id_fkey;
ALTER TABLE naijue_erp.inventory_ledger ADD CONSTRAINT inventory_ledger_source_stocktake_line_id_fkey
    FOREIGN KEY (source_stocktake_line_id) REFERENCES naijue_erp.stocktake_line(id);
ALTER TABLE naijue_erp.inventory_ledger DROP CONSTRAINT IF EXISTS ledger_stocktake_operation_endpoint;
ALTER TABLE naijue_erp.inventory_ledger ADD CONSTRAINT ledger_stocktake_operation_endpoint
    UNIQUE (operation_id, source_stocktake_line_id, endpoint);
CREATE INDEX IF NOT EXISTS inventory_ledger_stocktake_source
    ON naijue_erp.inventory_ledger USING btree (source_stocktake_line_id, source_document_version);

ALTER TABLE naijue_erp.inventory_ledger DROP CONSTRAINT IF EXISTS ledger_closed_source;
ALTER TABLE naijue_erp.inventory_ledger ADD CONSTRAINT ledger_closed_source CHECK (
    (((((((event_kind = 'CUTOFF_BASELINE'::text) AND (source_import_batch_id IS NOT NULL) AND (source_sales_line_id IS NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NULL) AND (source_stocktake_line_id IS NULL) AND (source_document_version IS NULL) AND (endpoint = 'IMPORT_BASELINE'::text) AND (reverses_entry_id IS NULL))
        OR ((event_kind = ANY (ARRAY['APPROVE'::text, 'UNAPPROVE'::text])) AND (source_import_batch_id IS NULL) AND (source_document_version IS NOT NULL)
            AND (((source_sales_line_id IS NOT NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NULL) AND (source_stocktake_line_id IS NULL) AND (endpoint = 'SALES_WAREHOUSE'::text))
                OR ((source_sales_line_id IS NULL) AND (source_transfer_line_id IS NOT NULL) AND (source_purchase_line_id IS NULL) AND (source_stocktake_line_id IS NULL) AND (endpoint = ANY (ARRAY['FROM'::text, 'TO'::text])))
                OR ((source_sales_line_id IS NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NOT NULL) AND (source_stocktake_line_id IS NULL) AND (endpoint = 'PURCHASE_WAREHOUSE'::text))
                OR ((source_sales_line_id IS NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NULL) AND (source_stocktake_line_id IS NOT NULL) AND (endpoint = 'STOCKTAKE_WAREHOUSE'::text))))) IS TRUE)
        AND (source_history_revision_id IS NULL) AND (source_history_sales_line_id IS NULL) AND (source_history_transfer_line_id IS NULL))
        OR ((event_kind = 'HISTORY_REVISION'::text) AND (source_history_revision_id IS NOT NULL) AND (source_import_batch_id IS NULL) AND (source_sales_line_id IS NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NULL) AND (source_stocktake_line_id IS NULL) AND (reverses_entry_id IS NULL) AND (source_document_version > 1)
            AND (((source_history_sales_line_id IS NOT NULL) AND (source_history_transfer_line_id IS NULL) AND (endpoint = 'SALES_WAREHOUSE'::text))
                OR ((source_history_sales_line_id IS NULL) AND (source_history_transfer_line_id IS NOT NULL) AND (endpoint = ANY (ARRAY['FROM'::text, 'TO'::text])))))) IS TRUE)
);

ALTER TABLE naijue_erp.inventory_ledger DROP CONSTRAINT IF EXISTS ledger_recorded_balance_pair;
ALTER TABLE naijue_erp.inventory_ledger ADD CONSTRAINT ledger_recorded_balance_pair CHECK (
    ((((quantity_before IS NULL) AND (quantity_after IS NULL))
        OR ((quantity_before IS NOT NULL) AND (quantity_after IS NOT NULL)
            AND (event_kind = ANY (ARRAY['APPROVE'::text, 'UNAPPROVE'::text]))
            AND (quantity_delta <> 0) AND (source_import_batch_id IS NULL)
            AND (source_history_revision_id IS NULL) AND (source_history_sales_line_id IS NULL) AND (source_history_transfer_line_id IS NULL)
            AND (source_document_version IS NOT NULL)
            AND (((source_sales_line_id IS NOT NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NULL) AND (source_stocktake_line_id IS NULL) AND (endpoint = 'SALES_WAREHOUSE'::text))
                OR ((source_sales_line_id IS NULL) AND (source_transfer_line_id IS NOT NULL) AND (source_purchase_line_id IS NULL) AND (source_stocktake_line_id IS NULL) AND (endpoint = ANY (ARRAY['FROM'::text, 'TO'::text])))
                OR ((source_sales_line_id IS NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NOT NULL) AND (source_stocktake_line_id IS NULL) AND (endpoint = 'PURCHASE_WAREHOUSE'::text))
                OR ((source_sales_line_id IS NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NULL) AND (source_stocktake_line_id IS NOT NULL) AND (endpoint = 'STOCKTAKE_WAREHOUSE'::text)))
            AND ((event_kind = 'UNAPPROVE'::text) = (num_nonnulls(reverses_entry_id, baseline_anchor_operation_id) = 1))
            AND (((quantity_after)::numeric - (quantity_before)::numeric) = (quantity_delta)::numeric))) IS TRUE)
);

CREATE OR REPLACE FUNCTION naijue_erp.validate_ledger_receipt_source() RETURNS trigger
    LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE r naijue_erp.operation_receipt%ROWTYPE; owner_id uuid;
BEGIN
  SELECT * INTO STRICT r FROM naijue_erp.operation_receipt WHERE id = NEW.operation_id;
  IF NEW.source_sales_line_id IS NOT NULL THEN
    SELECT sales_id INTO STRICT owner_id FROM naijue_erp.sales_line WHERE id = NEW.source_sales_line_id;
    IF r.target_type <> 'SALES' THEN RAISE EXCEPTION 'sales ledger requires sales receipt' USING ERRCODE = '23514'; END IF;
  ELSIF NEW.source_transfer_line_id IS NOT NULL THEN
    SELECT transfer_id INTO STRICT owner_id FROM naijue_erp.transfer_line WHERE id = NEW.source_transfer_line_id;
    IF r.target_type <> 'TRANSFER' THEN RAISE EXCEPTION 'transfer ledger requires transfer receipt' USING ERRCODE = '23514'; END IF;
  ELSIF NEW.source_purchase_line_id IS NOT NULL THEN
    SELECT purchase_id INTO STRICT owner_id FROM naijue_erp.purchase_line WHERE id = NEW.source_purchase_line_id;
    IF r.target_type <> 'PURCHASE' THEN RAISE EXCEPTION 'purchase ledger requires purchase receipt' USING ERRCODE = '23514'; END IF;
  ELSE
    SELECT stocktake_id INTO STRICT owner_id FROM naijue_erp.stocktake_line WHERE id = NEW.source_stocktake_line_id;
    IF r.target_type <> 'STOCKTAKE' THEN RAISE EXCEPTION 'stocktake ledger requires stocktake receipt' USING ERRCODE = '23514'; END IF;
  END IF;
  IF owner_id IS DISTINCT FROM r.target_id OR NEW.event_kind <> r.action OR NEW.source_document_version::text IS DISTINCT FROM r.result_data->>'version' THEN
    RAISE EXCEPTION 'ledger source kind target action or version differs from receipt' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION naijue_erp.validate_exact_native_reversal() RETURNS trigger
    LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE original naijue_erp.inventory_ledger%ROWTYPE;
BEGIN
  IF NEW.event_kind = 'UNAPPROVE' AND NEW.baseline_anchor_operation_id IS NULL THEN
    SELECT * INTO STRICT original FROM naijue_erp.inventory_ledger WHERE id = NEW.reverses_entry_id;
    IF original.event_kind <> 'APPROVE'
      OR original.source_sales_line_id IS DISTINCT FROM NEW.source_sales_line_id
      OR original.source_transfer_line_id IS DISTINCT FROM NEW.source_transfer_line_id
      OR original.source_purchase_line_id IS DISTINCT FROM NEW.source_purchase_line_id
      OR original.source_stocktake_line_id IS DISTINCT FROM NEW.source_stocktake_line_id
      OR original.endpoint IS DISTINCT FROM NEW.endpoint OR original.warehouse_id <> NEW.warehouse_id OR original.sku_id <> NEW.sku_id
      OR original.business_date <> NEW.business_date OR original.quantity_delta::numeric + NEW.quantity_delta::numeric <> 0 THEN
      RAISE EXCEPTION 'reversal must match exact original native source and endpoint' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION naijue_erp.validate_recorded_live_balance_commit() RETURNS trigger
    LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE r naijue_erp.operation_receipt%ROWTYPE; final_row naijue_erp.inventory_balance%ROWTYPE;
  prior_quantity numeric; prior_version numeric; total numeric; effects bigint;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger WHERE operation_id=NEW.last_operation_id AND warehouse_id=NEW.warehouse_id AND sku_id=NEW.sku_id AND event_kind IN ('APPROVE','UNAPPROVE') AND quantity_before IS NOT NULL AND quantity_after IS NOT NULL) THEN RETURN NULL; END IF;
  SELECT * INTO STRICT r FROM naijue_erp.operation_receipt WHERE id=NEW.last_operation_id AND xmin::text::bigint=mod(pg_current_xact_id()::text::numeric,4294967296)::bigint;
  IF r.target_type NOT IN ('SALES','TRANSFER','PURCHASE','STOCKTAKE') OR r.action NOT IN ('APPROVE','UNAPPROVE') OR r.status<>'COMMITTED'
    OR EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger WHERE operation_id=r.id AND warehouse_id=NEW.warehouse_id AND sku_id=NEW.sku_id
      AND (event_kind<>r.action OR quantity_before IS NULL OR quantity_after IS NULL OR posted_at IS DISTINCT FROM r.completed_at))
  THEN RAISE EXCEPTION 'Exact new native receipt and recorded current operation required' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.last_operation_id IS NOT DISTINCT FROM NEW.last_operation_id THEN RETURN NULL; END IF;
    prior_quantity:=OLD.quantity::numeric; prior_version:=OLD.version::numeric;
  ELSE
    prior_quantity:=0; prior_version:=0;
    IF EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger WHERE warehouse_id=NEW.warehouse_id AND sku_id=NEW.sku_id AND operation_id<>NEW.last_operation_id) THEN
      RAISE EXCEPTION 'A previously used key cannot be rebuilt as zero' USING ERRCODE='23514'; END IF;
  END IF;
  SELECT sum(quantity_delta::numeric),count(*) INTO total,effects FROM naijue_erp.inventory_ledger WHERE operation_id=r.id AND warehouse_id=NEW.warehouse_id AND sku_id=NEW.sku_id;
  SELECT * INTO STRICT final_row FROM naijue_erp.inventory_balance WHERE warehouse_id=NEW.warehouse_id AND sku_id=NEW.sku_id;
  IF effects=0 OR final_row.quantity::numeric IS DISTINCT FROM prior_quantity+total OR final_row.version::numeric IS DISTINCT FROM prior_version+effects
    OR final_row.last_operation_id IS DISTINCT FROM r.id OR final_row.updated_at IS DISTINCT FROM r.completed_at THEN
    RAISE EXCEPTION 'Recorded live balance differs from exact current operation total/version' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION naijue_erp.validate_sparse_balance_commit() RETURNS trigger
    LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE r naijue_erp.operation_receipt%ROWTYPE; final_row naijue_erp.inventory_balance%ROWTYPE; baseline naijue_erp.inventory_ledger%ROWTYPE;
  b naijue_erp.import_batch%ROWTYPE; a naijue_erp.audit_change%ROWTYPE; total numeric; effects bigint;
BEGIN
  IF TG_OP='INSERT' AND current_user='erp_unified27_runtime_2393dbc6db9581c2' THEN
    IF naijue_erp.standard_business_ready() IS DISTINCT FROM true THEN RAISE EXCEPTION 'STANDARD_PUBLICATION_REQUIRED' USING ERRCODE='23514'; END IF;
    SELECT * INTO STRICT r FROM naijue_erp.operation_receipt WHERE id=NEW.last_operation_id;
    IF naijue_erp.standard_inventory_key_proof(NEW.warehouse_id,NEW.sku_id)->>'state' IS DISTINCT FROM 'EXPLICIT_ZERO'
      OR r.target_type NOT IN ('SALES','TRANSFER','PURCHASE','STOCKTAKE') OR r.action NOT IN ('APPROVE','UNAPPROVE') OR r.status<>'COMMITTED'
    THEN RAISE EXCEPTION 'STANDARD_FIRST_SCOPE_BALANCE_REQUIRED' USING ERRCODE='23514'; END IF;
    SELECT coalesce(sum(l.quantity_delta::numeric),0),count(*) INTO total,effects FROM naijue_erp.inventory_ledger l WHERE l.operation_id=r.id AND l.warehouse_id=NEW.warehouse_id AND l.sku_id=NEW.sku_id;
    SELECT * INTO STRICT final_row FROM naijue_erp.inventory_balance WHERE warehouse_id=NEW.warehouse_id AND sku_id=NEW.sku_id;
    IF effects=0 OR final_row.quantity::numeric IS DISTINCT FROM total OR final_row.version::numeric IS DISTINCT FROM effects OR final_row.last_operation_id IS DISTINCT FROM r.id OR final_row.updated_at IS DISTINCT FROM r.completed_at
    THEN RAISE EXCEPTION 'STANDARD_FIRST_SCOPE_REAL_EFFECT_DIFFERS' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  SELECT * INTO STRICT r FROM naijue_erp.operation_receipt WHERE id = NEW.last_operation_id;
  IF TG_OP='INSERT' AND NEW.quantity=0 AND r.target_type='IMPORT' AND r.action='IMPORT_CHUNK'
     AND r.result_data->>'phase'='KEYS' AND EXISTS(SELECT 1 FROM naijue_erp.audit_change x WHERE x.operation_id=r.id AND x.after_values ? 'whole_package_v2') THEN
    SELECT * INTO STRICT a FROM naijue_erp.audit_change WHERE operation_id=r.id;
    PERFORM naijue_erp.standard_whole_package_validate_context_v2((a.after_values->'whole_package_v2'->>'root_operation')::uuid,false);
    IF r.status IS DISTINCT FROM 'COMMITTED' OR r.completed_at IS DISTINCT FROM NEW.updated_at OR NEW.version IS DISTINCT FROM 1 OR NEW.last_operation_id IS DISTINCT FROM r.id
      OR a.actor_account_id IS DISTINCT FROM r.actor_account_id OR a.object_id IS DISTINCT FROM r.target_id OR a.occurred_at IS DISTINCT FROM r.completed_at
      OR (SELECT count(*) FROM pg_catalog.jsonb_array_elements(a.after_values->'records') item WHERE item->>'target_type'='INVENTORY_KEY' AND item->'fields'->>'warehouse_id'=NEW.warehouse_id::text AND item->'fields'->>'sku_id'=NEW.sku_id::text AND item->'fields'->>'quantity'='0' AND item->>'ledger_entry_id' IS NULL AND EXISTS(SELECT 1 FROM naijue_erp.import_record src WHERE src.id=(item->>'id')::uuid AND src.import_batch_id=r.target_id AND src.target_type='INVENTORY_KEY' AND src.status='IMPORTED' AND src.target_id=naijue_erp.standard_inventory_key_id(NEW.warehouse_id,NEW.sku_id) AND naijue_erp.standard_import_record_proof(src.id)->>'operation_id'=r.id::text))<>1
      OR EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.warehouse_id=NEW.warehouse_id AND l.sku_id=NEW.sku_id)
      OR NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_balance q WHERE q.warehouse_id=NEW.warehouse_id AND q.sku_id=NEW.sku_id AND q.quantity=0 AND q.version=1 AND q.last_operation_id=r.id AND q.updated_at=r.completed_at)
    THEN RAISE EXCEPTION 'STANDARD_EXPLICIT_ZERO_BALANCE_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  IF r.target_type IN ('HISTORY_SALES','HISTORY_TRANSFER') THEN RAISE EXCEPTION 'FRESH35_HISTORICAL_BALANCE_RETIRED' USING ERRCODE='23514'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF r.target_type = 'IMPORT' THEN RAISE EXCEPTION 'an import receipt cannot overwrite existing stock' USING ERRCODE = '23514'; END IF;
    RETURN NULL;
  END IF;
  IF r.target_type IN ('SALES', 'TRANSFER', 'PURCHASE', 'STOCKTAKE') THEN
    IF r.action NOT IN ('APPROVE','UNAPPROVE') OR r.status <> 'COMMITTED' OR NOT naijue_erp.inventory_runtime_key_admitted(NEW.warehouse_id, NEW.sku_id) THEN
      RAISE EXCEPTION 'first native balance requires published runtime approval' USING ERRCODE = '23514'; END IF;
    SELECT * INTO STRICT b FROM naijue_erp.import_batch WHERE status = 'IMPORTED' AND inventory_mode = 'CUTOFF_STOCK_BASELINE';
    IF b.mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1' THEN
      IF NOT naijue_erp.standard_business_ready() OR (naijue_erp.standard_inventory_key_proof(NEW.warehouse_id,NEW.sku_id)->>'state' NOT IN ('EXPLICIT_ZERO')
        AND NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_key_admission(NEW.warehouse_id,NEW.sku_id) k WHERE k.admitted AND (k.warehouse_basis='POST_CUTOFF_CREATED' OR k.sku_basis='POST_CUTOFF_CREATED')))
       THEN RAISE EXCEPTION 'STANDARD_FIRST_BALANCE_REQUIRES_PROVEN_ZERO_OR_NATIVE_CREATION' USING ERRCODE='23514'; END IF;
    ELSE
      IF b.completed_at IS NULL OR (b.checkpoint->>'sequence')::bigint <= 0 OR b.checkpoint->'expected'->>'IMPORT_BATCH' IS DISTINCT FROM '1'
        OR b.checkpoint->'counts' IS DISTINCT FROM b.checkpoint->'expected'
        OR (b.checkpoint->>'cursor')::numeric IS DISTINCT FROM (b.checkpoint->'counts'->>'WAREHOUSE')::numeric + (b.checkpoint->'counts'->>'SKU')::numeric + (b.checkpoint->'counts'->>'INVENTORY_LEDGER')::numeric + (b.checkpoint->'counts'->>'IMPORT_BATCH')::numeric
        OR NOT EXISTS (SELECT 1 FROM naijue_erp.import_record WHERE import_batch_id = b.id AND status = 'IMPORTED' AND target_type = 'IMPORT_BATCH' AND target_id = b.id AND source_entity_type = 'INVENTORY_SCOPE_APPROVAL' AND source_key = 'FINAL_COMPLETE_SCOPE' AND decision_reason = 'COMPLETE_SCOPE;ABSENT_IS_ZERO;ALL_FILES_VERIFIED;FINAL_DELTA_VERIFIED;NO_UNRESOLVED_EXCEPTIONS' AND source_record_hash = b.source_hash AND source_file_ref = b.source_manifest_ref) THEN
        RAISE EXCEPTION 'first native balance requires complete immutable publication' USING ERRCODE = '23514'; END IF;
    END IF;
    SELECT * INTO STRICT a FROM naijue_erp.audit_change WHERE operation_id = r.id;
    IF a.object_type IS DISTINCT FROM r.target_type OR a.object_id IS DISTINCT FROM r.target_id OR a.action IS DISTINCT FROM r.action OR a.actor_account_id IS DISTINCT FROM r.actor_account_id OR a.new_version::text IS DISTINCT FROM r.result_data->>'version' OR a.old_version + 1 IS DISTINCT FROM a.new_version THEN
      RAISE EXCEPTION 'first native balance requires exact native receipt and audit' USING ERRCODE = '23514'; END IF;
    IF (r.target_type = 'SALES' AND NOT EXISTS (SELECT 1 FROM naijue_erp.sales_header h WHERE h.id = r.target_id AND h.status = CASE r.action WHEN 'APPROVE' THEN 'APPROVED' ELSE 'DRAFT' END AND h.version = a.new_version))
      OR (r.target_type = 'TRANSFER' AND NOT EXISTS (SELECT 1 FROM naijue_erp.transfer_header h WHERE h.id = r.target_id AND h.status = CASE r.action WHEN 'APPROVE' THEN 'APPROVED' ELSE 'DRAFT' END AND h.version = a.new_version))
      OR (r.target_type = 'PURCHASE' AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header h WHERE h.id = r.target_id AND h.status = CASE r.action WHEN 'APPROVE' THEN 'APPROVED' ELSE 'DRAFT' END AND h.version = a.new_version))
      OR (r.target_type = 'STOCKTAKE' AND NOT EXISTS (SELECT 1 FROM naijue_erp.stocktake_header h WHERE h.id = r.target_id AND h.status = CASE r.action WHEN 'APPROVE' THEN 'APPROVED' ELSE 'DRAFT' END AND h.version = a.new_version)) THEN
      RAISE EXCEPTION 'first native balance cannot use cutoff history or another document' USING ERRCODE = '23514'; END IF;
    IF EXISTS (SELECT 1 FROM naijue_erp.inventory_ledger WHERE warehouse_id = NEW.warehouse_id AND sku_id = NEW.sku_id AND operation_id <> r.id)
      OR EXISTS (SELECT 1 FROM naijue_erp.inventory_ledger l
        LEFT JOIN naijue_erp.sales_line sl ON sl.id = l.source_sales_line_id
        LEFT JOIN naijue_erp.transfer_line tl ON tl.id = l.source_transfer_line_id
        LEFT JOIN naijue_erp.purchase_line pl ON pl.id = l.source_purchase_line_id
        LEFT JOIN naijue_erp.stocktake_line kl ON kl.id = l.source_stocktake_line_id
        WHERE l.operation_id = r.id AND l.warehouse_id = NEW.warehouse_id AND l.sku_id = NEW.sku_id
          AND (l.event_kind <> r.action OR l.reverses_entry_id IS NOT NULL OR (r.action='UNAPPROVE' AND l.baseline_anchor_operation_id IS NULL) OR (r.action='APPROVE' AND l.baseline_anchor_operation_id IS NOT NULL) OR l.source_import_batch_id IS NOT NULL
            OR l.source_document_version IS DISTINCT FROM a.new_version OR l.posted_at IS DISTINCT FROM r.completed_at
            OR (r.target_type = 'SALES' AND (sl.sales_id IS DISTINCT FROM r.target_id OR l.source_transfer_line_id IS NOT NULL OR l.source_purchase_line_id IS NOT NULL OR l.source_stocktake_line_id IS NOT NULL))
            OR (r.target_type = 'TRANSFER' AND (tl.transfer_id IS DISTINCT FROM r.target_id OR l.source_sales_line_id IS NOT NULL OR l.source_purchase_line_id IS NOT NULL OR l.source_stocktake_line_id IS NOT NULL))
            OR (r.target_type = 'PURCHASE' AND (pl.purchase_id IS DISTINCT FROM r.target_id OR l.source_sales_line_id IS NOT NULL OR l.source_transfer_line_id IS NOT NULL OR l.source_stocktake_line_id IS NOT NULL))
            OR (r.target_type = 'STOCKTAKE' AND (kl.stocktake_id IS DISTINCT FROM r.target_id OR l.source_sales_line_id IS NOT NULL OR l.source_transfer_line_id IS NOT NULL OR l.source_purchase_line_id IS NOT NULL)))) THEN
      RAISE EXCEPTION 'first native balance requires only exact new operation effects' USING ERRCODE = '23514'; END IF;
    SELECT COALESCE(SUM(quantity_delta::numeric), 0), COUNT(*) INTO total, effects FROM naijue_erp.inventory_ledger WHERE operation_id = r.id AND warehouse_id = NEW.warehouse_id AND sku_id = NEW.sku_id;
    SELECT * INTO STRICT final_row FROM naijue_erp.inventory_balance WHERE warehouse_id = NEW.warehouse_id AND sku_id = NEW.sku_id;
    IF effects = 0 OR final_row.quantity::numeric IS DISTINCT FROM total OR final_row.version::numeric IS DISTINCT FROM effects OR final_row.last_operation_id IS DISTINCT FROM r.id OR final_row.updated_at IS DISTINCT FROM r.completed_at THEN
      RAISE EXCEPTION 'first native balance must equal exact cumulative operation delta and effect count' USING ERRCODE = '23514'; END IF;
    RETURN NULL;
  END IF;
  IF r.target_type <> 'IMPORT' OR r.action <> 'IMPORT_CHUNK' THEN RAISE EXCEPTION 'unsupported fresh balance receipt' USING ERRCODE = '23514'; END IF;
  SELECT * INTO STRICT baseline FROM naijue_erp.inventory_ledger WHERE operation_id = r.id AND warehouse_id = NEW.warehouse_id AND sku_id = NEW.sku_id AND event_kind = 'CUTOFF_BASELINE';
  SELECT * INTO STRICT final_row FROM naijue_erp.inventory_balance WHERE warehouse_id = NEW.warehouse_id AND sku_id = NEW.sku_id;
  IF final_row.quantity IS DISTINCT FROM baseline.quantity_delta OR final_row.version <> 1 OR final_row.last_operation_id IS DISTINCT FROM r.id OR final_row.updated_at IS DISTINCT FROM r.completed_at OR baseline.source_import_batch_id IS DISTINCT FROM r.target_id THEN
    RAISE EXCEPTION 'fresh baseline balance requires its exact nonzero real import effect' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END;
$$;

ALTER TABLE naijue_erp.stocktake_header ENABLE ROW LEVEL SECURITY;
ALTER TABLE naijue_erp.stocktake_line ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.stocktake_header;
CREATE POLICY standard_published_runtime ON naijue_erp.stocktake_header TO erp_unified27_runtime_2393dbc6db9581c2
    USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready());
DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.stocktake_line;
CREATE POLICY standard_published_runtime ON naijue_erp.stocktake_line TO erp_unified27_runtime_2393dbc6db9581c2
    USING ((SELECT naijue_erp.standard_business_ready()) AND stocktake_id IN (SELECT h.id FROM naijue_erp.stocktake_header h))
    WITH CHECK (naijue_erp.standard_business_ready() AND stocktake_id IN (SELECT h.id FROM naijue_erp.stocktake_header h));

REVOKE ALL ON TABLE naijue_erp.stocktake_header, naijue_erp.stocktake_line FROM PUBLIC;
REVOKE ALL ON SEQUENCE naijue_erp.stocktake_number_seq, naijue_erp.stocktake_approve_seq FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE naijue_erp.stocktake_header, naijue_erp.stocktake_line TO erp_unified27_runtime_2393dbc6db9581c2;
GRANT SELECT, USAGE, UPDATE ON SEQUENCE naijue_erp.stocktake_number_seq, naijue_erp.stocktake_approve_seq TO erp_unified27_runtime_2393dbc6db9581c2;

COMMIT;
