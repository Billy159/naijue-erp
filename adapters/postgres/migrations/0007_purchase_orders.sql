-- Idempotent migration: Purchase Orders (进货单) schema, number sequence,
-- operation receipt / audit / inventory ledger constraints, triggers, RLS and runtime grants.

BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE TABLE IF NOT EXISTS naijue_erp.purchase_header (
    id uuid NOT NULL,
    number text NOT NULL,
    business_type text NOT NULL,
    business_date date NOT NULL,
    supplier_id uuid NOT NULL,
    warehouse_id uuid NOT NULL,
    status text NOT NULL,
    total_amount numeric(18,2) NOT NULL,
    note text,
    version integer NOT NULL,
    created_by_account_id uuid,
    created_by_staff_id uuid,
    created_hall_id uuid,
    created_at timestamp with time zone,
    updated_at timestamp with time zone,
    approved_by_account_id uuid,
    approved_by_staff_id uuid,
    approved_at timestamp with time zone,
    responsible_staff_id uuid,
    stock_basis text NOT NULL,
    import_batch_id uuid,
    CONSTRAINT purchase_header_pkey PRIMARY KEY (id),
    CONSTRAINT purchase_header_business_type_check CHECK ((business_type = ANY (ARRAY['PURCHASE'::text, 'RETURN'::text]))),
    CONSTRAINT purchase_header_number_check CHECK ((length(number) > 0)),
    CONSTRAINT purchase_header_status_check CHECK ((status = ANY (ARRAY['DRAFT'::text, 'APPROVED'::text, 'VOID'::text]))),
    CONSTRAINT purchase_header_stock_basis_check CHECK ((stock_basis = ANY (ARRAY['RUNTIME_LEDGER'::text, 'CUTOFF_HISTORY'::text]))),
    CONSTRAINT purchase_header_version_check CHECK ((version > 0)),
    CONSTRAINT unified_approval_state CHECK (((status = 'APPROVED'::text) OR ((approved_by_account_id IS NULL) AND (approved_by_staff_id IS NULL) AND (approved_at IS NULL)))),
    CONSTRAINT purchase_header_supplier_id_fkey FOREIGN KEY (supplier_id) REFERENCES naijue_erp.supplier(id),
    CONSTRAINT purchase_header_warehouse_id_fkey FOREIGN KEY (warehouse_id) REFERENCES naijue_erp.warehouse(id),
    CONSTRAINT purchase_header_created_by_account_id_fkey FOREIGN KEY (created_by_account_id) REFERENCES naijue_erp.user_account(id),
    CONSTRAINT purchase_header_created_by_staff_id_fkey FOREIGN KEY (created_by_staff_id) REFERENCES naijue_erp.staff(id),
    CONSTRAINT purchase_header_created_hall_id_fkey FOREIGN KEY (created_hall_id) REFERENCES naijue_erp.hall(id),
    CONSTRAINT purchase_header_approved_by_account_id_fkey FOREIGN KEY (approved_by_account_id) REFERENCES naijue_erp.user_account(id),
    CONSTRAINT purchase_header_approved_by_staff_id_fkey FOREIGN KEY (approved_by_staff_id) REFERENCES naijue_erp.staff(id),
    CONSTRAINT purchase_header_responsible_staff_id_fkey FOREIGN KEY (responsible_staff_id) REFERENCES naijue_erp.staff(id),
    CONSTRAINT purchase_header_import_batch_id_fkey FOREIGN KEY (import_batch_id) REFERENCES naijue_erp.import_batch(id)
);
ALTER TABLE naijue_erp.purchase_header OWNER TO erp35_owner_20261110_r3;

CREATE UNIQUE INDEX IF NOT EXISTS purchase_header_runtime_number_uidx
    ON naijue_erp.purchase_header USING btree (number) WHERE (stock_basis = 'RUNTIME_LEDGER'::text);
CREATE INDEX IF NOT EXISTS purchase_header_created_order
    ON naijue_erp.purchase_header USING btree (created_at DESC NULLS LAST, id ASC);
CREATE INDEX IF NOT EXISTS purchase_header_business_date_idx
    ON naijue_erp.purchase_header USING btree (business_date DESC, id DESC);
CREATE INDEX IF NOT EXISTS purchase_header_supplier_idx
    ON naijue_erp.purchase_header USING btree (supplier_id);
CREATE INDEX IF NOT EXISTS purchase_header_warehouse_idx
    ON naijue_erp.purchase_header USING btree (warehouse_id);
CREATE INDEX IF NOT EXISTS purchase_header_status_idx
    ON naijue_erp.purchase_header USING btree (status);

CREATE TABLE IF NOT EXISTS naijue_erp.purchase_line (
    id uuid NOT NULL,
    purchase_id uuid NOT NULL,
    line_no integer NOT NULL,
    sku_id uuid NOT NULL,
    quantity bigint NOT NULL,
    unit_price numeric(18,2) NOT NULL,
    line_amount numeric(18,2) NOT NULL,
    product_code_snapshot text,
    product_name_snapshot text,
    color_name_snapshot text,
    fit_name_snapshot text,
    size_name_snapshot text,
    barcode_snapshot text,
    is_current boolean NOT NULL,
    current_line_no integer GENERATED ALWAYS AS (CASE WHEN is_current THEN line_no ELSE NULL::integer END) STORED,
    CONSTRAINT purchase_line_pkey PRIMARY KEY (id),
    CONSTRAINT purchase_line_line_no_check CHECK ((line_no > 0)),
    CONSTRAINT purchase_line_quantity_check CHECK ((quantity <> 0)),
    CONSTRAINT purchase_line_unit_price_check CHECK ((unit_price >= (0)::numeric)),
    CONSTRAINT purchase_line_amount_check CHECK ((line_amount = round(((quantity)::numeric * unit_price), 2))),
    CONSTRAINT purchase_line_current_position UNIQUE (purchase_id, current_line_no) DEFERRABLE INITIALLY DEFERRED,
    CONSTRAINT purchase_line_purchase_id_fkey FOREIGN KEY (purchase_id) REFERENCES naijue_erp.purchase_header(id),
    CONSTRAINT purchase_line_sku_id_fkey FOREIGN KEY (sku_id) REFERENCES naijue_erp.sku(id)
);
ALTER TABLE naijue_erp.purchase_line OWNER TO erp35_owner_20261110_r3;

CREATE INDEX IF NOT EXISTS purchase_line_purchase_idx ON naijue_erp.purchase_line USING btree (purchase_id);
CREATE INDEX IF NOT EXISTS purchase_line_sku_idx ON naijue_erp.purchase_line USING btree (sku_id);

CREATE SEQUENCE IF NOT EXISTS naijue_erp.runtime_purchase_document_number_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE naijue_erp.runtime_purchase_document_number_seq OWNER TO erp35_owner_20261110_r3;

ALTER TABLE naijue_erp.runtime_document_number_allocation
    DROP CONSTRAINT IF EXISTS runtime_document_number_allocation_document_kind_check;
ALTER TABLE naijue_erp.runtime_document_number_allocation
    ADD CONSTRAINT runtime_document_number_allocation_document_kind_check
    CHECK ((document_kind = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text])));

ALTER TABLE naijue_erp.operation_receipt
    ADD COLUMN IF NOT EXISTS target_purchase_id uuid GENERATED ALWAYS AS (
        CASE WHEN (target_type = 'PURCHASE'::text) THEN target_id ELSE NULL::uuid END
    ) STORED;
ALTER TABLE naijue_erp.operation_receipt
    DROP CONSTRAINT IF EXISTS operation_receipt_target_purchase_id_fkey;
ALTER TABLE naijue_erp.operation_receipt
    ADD CONSTRAINT operation_receipt_target_purchase_id_fkey
    FOREIGN KEY (target_purchase_id) REFERENCES naijue_erp.purchase_header(id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE naijue_erp.operation_receipt DROP CONSTRAINT IF EXISTS receipt_target_kind;
ALTER TABLE naijue_erp.operation_receipt ADD CONSTRAINT receipt_target_kind CHECK (
    (((((target_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text, 'CUSTOMER'::text, 'SUPPLIER'::text, 'IMPORT'::text]))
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
                    ELSE (((target_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text])) AND (action = ANY (ARRAY['SAVE'::text, 'APPROVE'::text, 'UNAPPROVE'::text, 'VOID'::text])))
                        OR ((target_type = ANY (ARRAY['CUSTOMER'::text, 'SUPPLIER'::text])) AND (action = ANY (ARRAY['CREATE'::text, 'EDIT'::text, 'DISABLE'::text, 'RESTORE'::text])))
                        OR ((target_type = 'IMPORT'::text) AND (action = ANY (ARRAY['IMPORT_STAGE'::text, 'IMPORT_CHUNK'::text, 'IMPORT_PUBLISH'::text]))))
                END IS TRUE)
                OR ((target_type = 'IMPORT'::text) AND (action = ANY (ARRAY['IMPORT_CORE_STAGE'::text, 'IMPORT_BIND_FULL_SOURCE'::text])))) IS TRUE)
        END IS TRUE)
        OR ((target_type = 'IMPORT'::text) AND (action = 'IMPORT_INITIALIZE_BARCODE_SCHEMES'::text))) IS TRUE)
        OR ((target_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text])) AND (action = 'MIGRATE_DOCUMENT'::text))) IS TRUE)
        OR ((target_type = 'IMPORT'::text) AND (action = 'IMPORT_INITIALIZE_CURRENT_ADMIN'::text))) IS TRUE)
);

ALTER TABLE naijue_erp.operation_receipt DROP CONSTRAINT IF EXISTS migration_result_metadata;
ALTER TABLE naijue_erp.operation_receipt ADD CONSTRAINT migration_result_metadata CHECK (
    ((action <> 'MIGRATE_DOCUMENT'::text) OR (((target_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text]))
        AND (result_data ?& ARRAY['batchId'::text, 'sourceRecordId'::text, 'exposureDigest'::text, 'baseline'::text])
        AND ((result_data -> 'ledgerEntryIds'::text) = '[]'::jsonb)
        AND ((result_data ->> 'exposureDigest'::text) ~ '^[0-9a-f]{64}$'::text)
        AND (jsonb_typeof((result_data -> 'baseline'::text)) = 'object'::text)) IS TRUE))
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
                            WHEN (target_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text])) THEN ((result_data ?& ARRAY['operationId'::text, 'version'::text, 'status'::text, 'ledgerEntryIds'::text]) AND (jsonb_typeof((result_data -> 'operationId'::text)) = 'string'::text) AND (NOT ((result_data ->> 'operationId'::text) IS DISTINCT FROM (id)::text)) AND (jsonb_typeof((result_data -> 'version'::text)) = 'number'::text) AND ((result_data ->> 'version'::text) ~ '^[1-9][0-9]*$'::text) AND (jsonb_typeof((result_data -> 'status'::text)) = 'string'::text) AND ((result_data ->> 'status'::text) = ANY (ARRAY['DRAFT'::text, 'APPROVED'::text, 'VOID'::text])) AND (jsonb_typeof((result_data -> 'ledgerEntryIds'::text)) = 'array'::text) AND
                            CASE target_type
                                WHEN 'SALES'::text THEN ((result_data ? 'salesId'::text) AND (NOT (result_data ? 'transferId'::text)) AND (NOT (result_data ? 'purchaseId'::text)) AND (jsonb_typeof((result_data -> 'salesId'::text)) = 'string'::text) AND (NOT ((result_data ->> 'salesId'::text) IS DISTINCT FROM (target_id)::text)))
                                WHEN 'TRANSFER'::text THEN ((result_data ? 'transferId'::text) AND (NOT (result_data ? 'salesId'::text)) AND (NOT (result_data ? 'purchaseId'::text)) AND (jsonb_typeof((result_data -> 'transferId'::text)) = 'string'::text) AND (NOT ((result_data ->> 'transferId'::text) IS DISTINCT FROM (target_id)::text)))
                                WHEN 'PURCHASE'::text THEN ((result_data ? 'purchaseId'::text) AND (NOT (result_data ? 'salesId'::text)) AND (NOT (result_data ? 'transferId'::text)) AND (jsonb_typeof((result_data -> 'purchaseId'::text)) = 'string'::text) AND (NOT ((result_data ->> 'purchaseId'::text) IS DISTINCT FROM (target_id)::text)))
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
    ADD COLUMN IF NOT EXISTS object_purchase_id uuid GENERATED ALWAYS AS (
        CASE WHEN (object_type = 'PURCHASE'::text) THEN object_id ELSE NULL::uuid END
    ) STORED;
ALTER TABLE naijue_erp.audit_change
    DROP CONSTRAINT IF EXISTS audit_change_object_purchase_id_fkey;
ALTER TABLE naijue_erp.audit_change
    ADD CONSTRAINT audit_change_object_purchase_id_fkey
    FOREIGN KEY (object_purchase_id) REFERENCES naijue_erp.purchase_header(id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE naijue_erp.audit_change DROP CONSTRAINT IF EXISTS audit_object_kind;
ALTER TABLE naijue_erp.audit_change ADD CONSTRAINT audit_object_kind CHECK (
    (((((object_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text, 'CUSTOMER'::text, 'SUPPLIER'::text, 'IMPORT'::text]))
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
                    ELSE (((object_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text])) AND (action = ANY (ARRAY['SAVE'::text, 'APPROVE'::text, 'UNAPPROVE'::text, 'VOID'::text])))
                        OR ((object_type = ANY (ARRAY['CUSTOMER'::text, 'SUPPLIER'::text])) AND (action = ANY (ARRAY['CREATE'::text, 'EDIT'::text, 'DISABLE'::text, 'RESTORE'::text])))
                        OR ((object_type = 'IMPORT'::text) AND (action = ANY (ARRAY['IMPORT_STAGE'::text, 'IMPORT_CHUNK'::text, 'IMPORT_PUBLISH'::text]))))
                END IS TRUE)
                OR ((object_type = 'IMPORT'::text) AND (action = ANY (ARRAY['IMPORT_CORE_STAGE'::text, 'IMPORT_BIND_FULL_SOURCE'::text])))) IS TRUE)
        END IS TRUE)
        OR ((object_type = 'IMPORT'::text) AND (action = 'IMPORT_INITIALIZE_BARCODE_SCHEMES'::text))) IS TRUE)
        OR ((object_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text])) AND (action = 'MIGRATE_DOCUMENT'::text))) IS TRUE)
        OR ((object_type = 'IMPORT'::text) AND (action = 'IMPORT_INITIALIZE_CURRENT_ADMIN'::text))) IS TRUE)
);

ALTER TABLE naijue_erp.audit_change DROP CONSTRAINT IF EXISTS audit_version_by_action;
ALTER TABLE naijue_erp.audit_change ADD CONSTRAINT audit_version_by_action CHECK (
    (((action = 'MIGRATE_DOCUMENT'::text) AND (old_version IS NULL) AND (new_version > 0) AND (before_values IS NULL)
        AND (object_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text])))
    OR ((action <> 'MIGRATE_DOCUMENT'::text) AND (new_version = (COALESCE(old_version, 0) + 1))))
);

ALTER TABLE naijue_erp.inventory_ledger
    ADD COLUMN IF NOT EXISTS source_purchase_line_id uuid;
ALTER TABLE naijue_erp.inventory_ledger
    DROP CONSTRAINT IF EXISTS inventory_ledger_source_purchase_line_id_fkey;
ALTER TABLE naijue_erp.inventory_ledger
    ADD CONSTRAINT inventory_ledger_source_purchase_line_id_fkey
    FOREIGN KEY (source_purchase_line_id) REFERENCES naijue_erp.purchase_line(id);
ALTER TABLE naijue_erp.inventory_ledger
    DROP CONSTRAINT IF EXISTS ledger_purchase_operation_endpoint;
ALTER TABLE naijue_erp.inventory_ledger
    ADD CONSTRAINT ledger_purchase_operation_endpoint
    UNIQUE (operation_id, source_purchase_line_id, endpoint);

CREATE INDEX IF NOT EXISTS inventory_ledger_purchase_source
    ON naijue_erp.inventory_ledger USING btree (source_purchase_line_id, source_document_version);
CREATE UNIQUE INDEX IF NOT EXISTS baseline_purchase_reversal_once
    ON naijue_erp.inventory_ledger USING btree (baseline_anchor_operation_id, source_purchase_line_id, endpoint)
    WHERE ((baseline_anchor_operation_id IS NOT NULL) AND (source_purchase_line_id IS NOT NULL));

ALTER TABLE naijue_erp.inventory_ledger DROP CONSTRAINT IF EXISTS ledger_closed_source;
ALTER TABLE naijue_erp.inventory_ledger ADD CONSTRAINT ledger_closed_source CHECK (
    (((((((event_kind = 'CUTOFF_BASELINE'::text) AND (source_import_batch_id IS NOT NULL) AND (source_sales_line_id IS NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NULL) AND (source_document_version IS NULL) AND (endpoint = 'IMPORT_BASELINE'::text) AND (reverses_entry_id IS NULL))
        OR ((event_kind = ANY (ARRAY['APPROVE'::text, 'UNAPPROVE'::text])) AND (source_import_batch_id IS NULL) AND (source_document_version IS NOT NULL)
            AND (((source_sales_line_id IS NOT NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NULL) AND (endpoint = 'SALES_WAREHOUSE'::text))
                OR ((source_sales_line_id IS NULL) AND (source_transfer_line_id IS NOT NULL) AND (source_purchase_line_id IS NULL) AND (endpoint = ANY (ARRAY['FROM'::text, 'TO'::text])))
                OR ((source_sales_line_id IS NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NOT NULL) AND (endpoint = 'PURCHASE_WAREHOUSE'::text))))) IS TRUE)
        AND (source_history_revision_id IS NULL) AND (source_history_sales_line_id IS NULL) AND (source_history_transfer_line_id IS NULL))
        OR ((event_kind = 'HISTORY_REVISION'::text) AND (source_history_revision_id IS NOT NULL) AND (source_import_batch_id IS NULL) AND (source_sales_line_id IS NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NULL) AND (reverses_entry_id IS NULL) AND (source_document_version > 1)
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
            AND (((source_sales_line_id IS NOT NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NULL) AND (endpoint = 'SALES_WAREHOUSE'::text))
                OR ((source_sales_line_id IS NULL) AND (source_transfer_line_id IS NOT NULL) AND (source_purchase_line_id IS NULL) AND (endpoint = ANY (ARRAY['FROM'::text, 'TO'::text])))
                OR ((source_sales_line_id IS NULL) AND (source_transfer_line_id IS NULL) AND (source_purchase_line_id IS NOT NULL) AND (endpoint = 'PURCHASE_WAREHOUSE'::text)))
            AND ((event_kind = 'UNAPPROVE'::text) = (num_nonnulls(reverses_entry_id, baseline_anchor_operation_id) = 1))
            AND (((quantity_after)::numeric - (quantity_before)::numeric) = (quantity_delta)::numeric))) IS TRUE)
);

CREATE OR REPLACE FUNCTION naijue_erp.assign_runtime_document_number() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE identity_row record; hall_normal boolean; sequence_value text; candidate text;
BEGIN
  IF NEW.number IS NOT NULL OR NEW.allocated_at IS DISTINCT FROM transaction_timestamp()
    OR NEW.document_kind NOT IN ('SALES','TRANSFER','PURCHASE') THEN
    RAISE EXCEPTION 'Document number must be assigned by the database' USING ERRCODE='23514';
  END IF;
  SELECT a.login_enabled,s.role,s.employment_status,s.hall_id INTO STRICT identity_row
    FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id=a.staff_id
    WHERE a.id=NEW.actor_account_id FOR SHARE OF a,s;
  IF NOT identity_row.login_enabled OR identity_row.employment_status<>'在职'
    OR identity_row.role NOT IN ('ADMIN','WAREHOUSE','SALESPERSON')
    OR (identity_row.role='SALESPERSON' AND (identity_row.hall_id IS NULL OR NEW.document_kind='PURCHASE')) THEN
    RAISE EXCEPTION 'Current account cannot allocate a document number' USING ERRCODE='23514';
  END IF;
  IF identity_row.hall_id IS NOT NULL THEN
    SELECT enabled INTO STRICT hall_normal FROM naijue_erp.hall WHERE id=identity_row.hall_id FOR SHARE;
    IF NOT hall_normal THEN RAISE EXCEPTION 'Current hall unavailable' USING ERRCODE='23514'; END IF;
  END IF;
  IF (NEW.document_kind='SALES' AND EXISTS(SELECT 1 FROM naijue_erp.sales_header WHERE id=NEW.document_id))
    OR (NEW.document_kind='TRANSFER' AND EXISTS(SELECT 1 FROM naijue_erp.transfer_header WHERE id=NEW.document_id))
    OR (NEW.document_kind='PURCHASE' AND EXISTS(SELECT 1 FROM naijue_erp.purchase_header WHERE id=NEW.document_id)) THEN
    RAISE EXCEPTION 'Cannot adopt an existing document into a new allocation' USING ERRCODE='23514';
  END IF;
  LOOP
    IF NEW.document_kind='SALES' THEN
      sequence_value:=nextval('naijue_erp.runtime_sales_document_number_seq'::regclass)::text;
      candidate:='V2-XS-'||lpad(sequence_value,greatest(12,length(sequence_value)),'0');
    ELSIF NEW.document_kind='TRANSFER' THEN
      sequence_value:=nextval('naijue_erp.runtime_transfer_document_number_seq'::regclass)::text;
      candidate:='V2-DB-'||lpad(sequence_value,greatest(12,length(sequence_value)),'0');
    ELSE
      sequence_value:=nextval('naijue_erp.runtime_purchase_document_number_seq'::regclass)::text;
      candidate:='V2-JH-'||lpad(sequence_value,greatest(12,length(sequence_value)),'0');
    END IF;
    EXIT WHEN NOT EXISTS(SELECT 1 FROM naijue_erp.runtime_document_number_allocation WHERE number=candidate)
      AND NOT EXISTS(SELECT 1 FROM naijue_erp.sales_header WHERE stock_basis='RUNTIME_LEDGER' AND number=candidate)
      AND NOT EXISTS(SELECT 1 FROM naijue_erp.transfer_header WHERE stock_basis='RUNTIME_LEDGER' AND number=candidate)
      AND NOT EXISTS(SELECT 1 FROM naijue_erp.purchase_header WHERE stock_basis='RUNTIME_LEDGER' AND number=candidate);
  END LOOP;
  NEW.number:=candidate; RETURN NEW;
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
    WHERE a.document_kind=kind AND a.document_id=NEW.id AND a.number=NEW.number AND a.actor_account_id=NEW.created_by_account_id) THEN
    RAISE EXCEPTION 'New runtime document requires its original database allocation' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION naijue_erp.guard_runtime_document_number() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.keep_purchase_line_owner() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'retained purchase line cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.purchase_id IS DISTINCT FROM OLD.purchase_id THEN
    RAISE EXCEPTION 'retained purchase line cannot move between documents or identities' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION naijue_erp.keep_purchase_line_owner() OWNER TO erp35_owner_20261110_r3;
GRANT EXECUTE ON FUNCTION naijue_erp.keep_purchase_line_owner() TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.guard_retained_catalogue_reference() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE valid boolean;
BEGIN
  IF TG_TABLE_NAME='product' THEN
    IF TG_OP='INSERT' OR NEW.category_id IS DISTINCT FROM OLD.category_id THEN
      SELECT deleted_at IS NULL INTO STRICT valid FROM naijue_erp.product_category WHERE id=NEW.category_id FOR SHARE;
      IF NOT valid THEN RAISE EXCEPTION 'Deleted category cannot be selected' USING ERRCODE='23514'; END IF;
    END IF;
  ELSIF TG_TABLE_NAME='product_category' THEN
    IF NEW.parent_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.parent_id IS DISTINCT FROM OLD.parent_id) THEN
      SELECT deleted_at IS NULL INTO STRICT valid FROM naijue_erp.product_category WHERE id=NEW.parent_id FOR SHARE;
      IF NOT valid THEN RAISE EXCEPTION 'Deleted parent category cannot be selected' USING ERRCODE='23514'; END IF;
    END IF;
  ELSIF TG_TABLE_NAME='sku' THEN
    IF TG_OP='INSERT' OR ROW(NEW.product_id,NEW.color_id,NEW.fit_id) IS DISTINCT FROM ROW(OLD.product_id,OLD.color_id,OLD.fit_id)
      OR (NOT OLD.enabled AND NEW.enabled) THEN
      SELECT p.deleted_at IS NULL AND pc.deleted_at IS NULL AND c.deleted_at IS NULL AND f.deleted_at IS NULL INTO STRICT valid
        FROM naijue_erp.product p JOIN naijue_erp.product_category pc ON pc.id=p.category_id
        CROSS JOIN naijue_erp.color c CROSS JOIN naijue_erp.fit f
        WHERE p.id=NEW.product_id AND c.id=NEW.color_id AND f.id=NEW.fit_id FOR SHARE OF p,pc,c,f;
      IF NOT valid THEN RAISE EXCEPTION 'Deleted catalogue identity cannot be selected by SKU' USING ERRCODE='23514'; END IF;
    END IF;
  ELSIF TG_TABLE_NAME IN ('sales_line','transfer_line','purchase_line') THEN
    IF TG_OP='INSERT' OR NEW.sku_id IS DISTINCT FROM OLD.sku_id OR (NOT OLD.is_current AND NEW.is_current) THEN
      PERFORM naijue_erp.assert_retained_sku_reference(NEW.sku_id);
    END IF;
  ELSIF TG_TABLE_NAME='inventory_ledger' THEN
    IF NEW.event_kind='APPROVE' THEN PERFORM naijue_erp.assert_retained_sku_reference(NEW.sku_id); END IF;
  ELSE RAISE EXCEPTION 'Unsupported retained reference guard' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION naijue_erp.guard_retained_catalogue_reference() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.assert_unified_current_actor(account uuid, at_time timestamp with time zone, kind text, target uuid, command text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE actor record; h jsonb; target_hall uuid; target_from_hall uuid; target_to_hall uuid;
BEGIN
 SELECT a.id,s.id AS staff_id,s.role,s.hall_id INTO STRICT actor FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id=a.staff_id
  LEFT JOIN naijue_erp.hall hall ON hall.id=s.hall_id
  WHERE a.id=account AND a.login_enabled AND s.employment_status='在职' AND (s.hall_id IS NULL OR hall.enabled) FOR SHARE OF a,s;
 IF at_time IS NULL OR (command='MIGRATE_DOCUMENT' AND at_time IS DISTINCT FROM transaction_timestamp()) THEN
  RAISE EXCEPTION 'current command must carry actual transaction actor/time' USING ERRCODE='23514'; END IF;
 IF kind='SALES' THEN
  SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.sales_header x WHERE id=target;
  target_hall:=(h->>'hall_id')::uuid;
  IF actor.role NOT IN ('ADMIN','WAREHOUSE','SALESPERSON') OR (actor.role='SALESPERSON' AND (actor.hall_id IS NULL OR actor.hall_id IS DISTINCT FROM target_hall OR command='UNAPPROVE'
      OR h->>'created_by_account_id' IS DISTINCT FROM account::text)) THEN
   RAISE EXCEPTION 'ordinary sales actor role/hall/unapprove scope denied' USING ERRCODE='42501'; END IF;
 ELSIF kind='TRANSFER' THEN
  SELECT to_jsonb(x),f.hall_id,t.hall_id INTO STRICT h,target_from_hall,target_to_hall
    FROM naijue_erp.transfer_header x JOIN naijue_erp.warehouse f ON f.id=x.from_warehouse_id JOIN naijue_erp.warehouse t ON t.id=x.to_warehouse_id WHERE x.id=target;
  IF actor.role NOT IN ('ADMIN','WAREHOUSE','SALESPERSON') OR (actor.role='SALESPERSON' AND (actor.hall_id IS NULL OR command='UNAPPROVE'
      OR (actor.hall_id IS DISTINCT FROM target_from_hall AND actor.hall_id IS DISTINCT FROM target_to_hall)
      OR h->>'created_role' IS DISTINCT FROM 'SALESPERSON'
      OR h->>'created_hall_id' IS DISTINCT FROM actor.hall_id::text
      OR h->>'created_by_account_id' IS DISTINCT FROM account::text)) THEN
   RAISE EXCEPTION 'ordinary transfer actor scope denied' USING ERRCODE='42501'; END IF;
 ELSIF kind='PURCHASE' THEN
  PERFORM 1 FROM naijue_erp.purchase_header x WHERE x.id=target;
  IF NOT FOUND THEN RAISE EXCEPTION 'ordinary purchase target not found' USING ERRCODE='23514'; END IF;
  IF actor.role NOT IN ('ADMIN','WAREHOUSE') THEN
   RAISE EXCEPTION 'ordinary purchase actor role denied' USING ERRCODE='42501'; END IF;
 ELSE RAISE EXCEPTION 'ordinary document kind required' USING ERRCODE='23514'; END IF;
 IF command='MIGRATE_DOCUMENT' AND actor.role<>'ADMIN' THEN RAISE EXCEPTION 'document conversion requires current administrator' USING ERRCODE='42501'; END IF;
END $$;
ALTER FUNCTION naijue_erp.assert_unified_current_actor(account uuid, at_time timestamp with time zone, kind text, target uuid, command text) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.assert_unified_current_actor(account uuid, at_time timestamp with time zone, kind text, target uuid, command text) FROM PUBLIC;
GRANT ALL ON FUNCTION naijue_erp.assert_unified_current_actor(account uuid, at_time timestamp with time zone, kind text, target uuid, command text) TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.validate_document_specification_commit() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $_$
DECLARE r naijue_erp.operation_receipt%ROWTYPE; parent naijue_erp.operation_receipt%ROWTYPE;
  pa naijue_erp.audit_change%ROWTYPE; current_actor record; item jsonb; actual jsonb;
  expected_raw text; barcode_count integer; parent_id uuid; actual_xid bigint; n integer; used boolean; parent_hall uuid;
  js_trim_chars text := chr(9)||chr(10)||chr(11)||chr(12)||chr(13)||chr(32)||chr(160)||chr(5760)
    ||chr(8192)||chr(8193)||chr(8194)||chr(8195)||chr(8196)||chr(8197)||chr(8198)||chr(8199)||chr(8200)||chr(8201)||chr(8202)
    ||chr(8232)||chr(8233)||chr(8239)||chr(8287)||chr(12288)||chr(65279);
BEGIN
  IF NEW.object_type<>'PRODUCT' OR NEW.action<>'EDIT' THEN RETURN NULL; END IF;
  SELECT * INTO r FROM naijue_erp.operation_receipt WHERE id=NEW.operation_id;
  SELECT a.login_enabled,s.role,s.employment_status,s.hall_id INTO current_actor
    FROM naijue_erp.user_account a JOIN naijue_erp.staff s ON s.id=a.staff_id
    WHERE a.id=NEW.actor_account_id FOR SHARE OF a,s;
  IF r.request_key NOT LIKE 'doc-spec:%' AND current_actor.role IS DISTINCT FROM 'SALESPERSON' THEN RETURN NULL; END IF;
  actual_xid:=mod(pg_current_xact_id()::text::numeric,4294967296)::bigint;
  IF r.id IS NULL OR r.request_key !~ '^doc-spec:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR split_part(r.request_key,':',3)<>NEW.object_id::text OR r.actor_account_id<>NEW.actor_account_id
    OR r.action<>'EDIT' OR r.target_type<>'PRODUCT' OR r.target_id<>NEW.object_id OR r.status<>'COMMITTED'
    OR r.completed_at<>NEW.occurred_at OR r.result_data<>jsonb_build_object('operationId',NEW.operation_id,'kind','PRODUCT','targetId',NEW.object_id,'version',NEW.new_version)
    OR NOT naijue_erp.maintenance_audit_is_current(NEW.operation_id)
    OR NOT EXISTS(SELECT 1 FROM naijue_erp.operation_receipt q WHERE q.id=r.id AND q.xmin::text::bigint=actual_xid)
    OR current_actor.login_enabled IS NOT TRUE OR current_actor.employment_status IS DISTINCT FROM '在职'
    OR current_actor.role NOT IN ('ADMIN','WAREHOUSE','SALESPERSON') THEN
    RAISE EXCEPTION 'Document append requires the exact original current actor audit and receipt' USING ERRCODE='23514';
  END IF;
  parent_id:=split_part(r.request_key,':',2)::uuid;
  SELECT * INTO parent FROM naijue_erp.operation_receipt q WHERE q.id=parent_id AND q.xmin::text::bigint=actual_xid;
  SELECT * INTO pa FROM naijue_erp.audit_change WHERE operation_id=parent_id;
  IF parent.id IS NULL OR parent.id=NEW.operation_id OR parent.actor_account_id<>NEW.actor_account_id OR parent.action<>'SAVE'
    OR parent.status<>'COMMITTED' OR parent.target_type NOT IN ('SALES','TRANSFER','PURCHASE') OR parent.completed_at<>NEW.occurred_at
    OR pa.operation_id IS NULL OR NOT naijue_erp.maintenance_audit_is_current(parent_id)
    OR pa.actor_account_id<>parent.actor_account_id OR pa.object_type<>parent.target_type OR pa.object_id<>parent.target_id
    OR pa.action<>'SAVE' OR pa.occurred_at<>parent.completed_at OR pa.new_version<>coalesce(pa.old_version,0)+1
    OR (pa.after_values->'header' ? 'status' AND pa.after_values->'header'->>'status' IS DISTINCT FROM 'DRAFT') OR pa.after_values->'header'->>'version' IS DISTINCT FROM pa.new_version::text
    OR parent.result_data->>'operationId' IS DISTINCT FROM parent_id::text OR parent.result_data->>'version' IS DISTINCT FROM pa.new_version::text
    OR parent.result_data->>'status' IS DISTINCT FROM 'DRAFT' OR parent.result_data->'ledgerEntryIds' IS DISTINCT FROM '[]'::jsonb
    OR NEW.old_version IS NULL OR NEW.new_version<>NEW.old_version+1
    OR NEW.before_values IS DISTINCT FROM (jsonb_build_object('version',NEW.old_version,'skus','[]'::jsonb) || CASE WHEN NEW.after_values ? 'barcodes' THEN jsonb_build_object('barcodes','[]'::jsonb) ELSE '{}'::jsonb END)
    OR jsonb_typeof(NEW.after_values) IS DISTINCT FROM 'object' OR NEW.after_values-ARRAY['version','skus','barcodes']<>'{}'::jsonb
    OR NEW.after_values->'version' IS DISTINCT FROM to_jsonb(NEW.new_version)
    OR jsonb_typeof(NEW.after_values->'skus') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Append must close with the exact same-transaction original DRAFT SAVE' USING ERRCODE='23514';
  END IF;
  IF pg_catalog.octet_length('['||NEW.before_values::text||','||NEW.after_values::text||']')>16777216 THEN
    RAISE EXCEPTION 'DOCUMENT_APPEND_EVIDENCE_TOO_LARGE' USING ERRCODE='23514'; END IF;
  IF jsonb_array_length(NEW.after_values->'skus') NOT BETWEEN 1 AND 5000
    OR jsonb_typeof(pa.after_values->'lines') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Bounded nonempty append and actual parent lines required' USING ERRCODE='23514';
  END IF;
  IF current_actor.hall_id IS NOT NULL THEN
    PERFORM 1 FROM naijue_erp.hall WHERE id=current_actor.hall_id AND enabled FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Current document actor hall unavailable' USING ERRCODE='42501'; END IF;
  ELSIF current_actor.role='SALESPERSON' THEN
    RAISE EXCEPTION 'Salesperson requires an actual hall' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM naijue_erp.product p WHERE p.id=NEW.object_id AND p.enabled AND p.deleted_at IS NULL AND p.version=NEW.new_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'Exact appended product root required' USING ERRCODE='23514'; END IF;
  IF parent.target_type='SALES' THEN
    SELECT h.hall_id INTO parent_hall FROM naijue_erp.sales_header h WHERE h.id=parent.target_id AND h.status='DRAFT' AND h.version=pa.new_version
      AND h.xmin::text::bigint=actual_xid AND parent.result_data->>'salesId'=h.id::text;
    IF NOT FOUND OR (current_actor.role='SALESPERSON' AND parent_hall IS DISTINCT FROM current_actor.hall_id) THEN
      RAISE EXCEPTION 'Append parent sales SAVE is outside current actor scope' USING ERRCODE='42501'; END IF;
  ELSIF parent.target_type='TRANSFER' THEN
    PERFORM 1 FROM naijue_erp.transfer_header h JOIN naijue_erp.warehouse f ON f.id=h.from_warehouse_id JOIN naijue_erp.warehouse t ON t.id=h.to_warehouse_id
      WHERE h.id=parent.target_id AND h.status='DRAFT' AND h.version=pa.new_version AND h.xmin::text::bigint=actual_xid
        AND parent.result_data->>'transferId'=h.id::text
        AND (current_actor.role IN ('ADMIN','WAREHOUSE') OR f.hall_id=current_actor.hall_id OR t.hall_id=current_actor.hall_id
          OR (h.created_role='SALESPERSON' AND h.created_hall_id=current_actor.hall_id AND h.created_by_account_id IS NOT NULL));
    IF NOT FOUND THEN RAISE EXCEPTION 'Append parent transfer SAVE is outside current actor scope' USING ERRCODE='42501'; END IF;
  ELSE
    PERFORM 1 FROM naijue_erp.purchase_header h
      WHERE h.id=parent.target_id AND h.status='DRAFT' AND h.version=pa.new_version AND h.xmin::text::bigint=actual_xid
        AND parent.result_data->>'purchaseId'=h.id::text
        AND current_actor.role IN ('ADMIN','WAREHOUSE');
    IF NOT FOUND THEN RAISE EXCEPTION 'Append parent purchase SAVE is outside current actor scope' USING ERRCODE='42501'; END IF;
  END IF;
  SELECT count(*) INTO n FROM naijue_erp.sku WHERE created_operation_id=NEW.operation_id;
  IF n<>jsonb_array_length(NEW.after_values->'skus') OR (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(NEW.after_values->'skus'))<>n THEN
    RAISE EXCEPTION 'Append evidence must equal the entire actual new SKU set' USING ERRCODE='23514'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(NEW.after_values->'skus') LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Exact nine-column SKU evidence required' USING ERRCODE='23514'; END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(item))<>9 OR NOT item ?& ARRAY['id','product_id','color_id','fit_id','size_id','sku_code','enabled','version','created_operation_id'] THEN
      RAISE EXCEPTION 'Exact nine-column SKU evidence required' USING ERRCODE='23514'; END IF;
    SELECT to_jsonb(s) INTO actual FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id=s.product_id
      JOIN naijue_erp.size_group_member m ON m.size_group_id=p.size_group_id AND m.size_id=s.size_id
      JOIN naijue_erp.size z ON z.id=m.size_id JOIN naijue_erp.color c ON c.id=s.color_id JOIN naijue_erp.fit f ON f.id=s.fit_id
      WHERE s.id=(item->>'id')::uuid AND s.product_id=NEW.object_id AND s.created_operation_id=NEW.operation_id
        AND s.version=1 AND s.enabled AND s.sku_code='NJNEW-'||replace(s.id::text,'-','')
        AND c.enabled AND c.deleted_at IS NULL AND f.enabled AND f.deleted_at IS NULL AND s.xmin::text::bigint=actual_xid;
    IF NOT FOUND OR actual IS DISTINCT FROM item THEN RAISE EXCEPTION 'Actual new SKU differs or lies outside current product group' USING ERRCODE='23514'; END IF;
    IF parent.target_type='SALES' THEN
      SELECT EXISTS(SELECT 1 FROM naijue_erp.sales_line l WHERE l.sales_id=parent.target_id AND EXISTS(SELECT 1 FROM naijue_erp.sku selected_sku WHERE selected_sku.id=l.sku_id AND selected_sku.product_id=NEW.object_id AND selected_sku.color_id=(item->>'color_id')::uuid AND selected_sku.fit_id=(item->>'fit_id')::uuid)
        AND l.is_current AND l.quantity<>0 AND l.xmin::text::bigint=actual_xid AND EXISTS(SELECT 1 FROM jsonb_array_elements(pa.after_values->'lines') a
          WHERE a->>'id'=l.id::text AND a->>'skuId'=l.sku_id::text AND a->>'quantity'=l.quantity::text AND a->'isCurrent'='true'::jsonb)) INTO used;
    ELSIF parent.target_type='TRANSFER' THEN
      SELECT EXISTS(SELECT 1 FROM naijue_erp.transfer_line l WHERE l.transfer_id=parent.target_id AND EXISTS(SELECT 1 FROM naijue_erp.sku selected_sku WHERE selected_sku.id=l.sku_id AND selected_sku.product_id=NEW.object_id AND selected_sku.color_id=(item->>'color_id')::uuid AND selected_sku.fit_id=(item->>'fit_id')::uuid)
        AND l.is_current AND l.quantity>0 AND l.xmin::text::bigint=actual_xid AND EXISTS(SELECT 1 FROM jsonb_array_elements(pa.after_values->'lines') a
          WHERE a->>'id'=l.id::text AND a->>'skuId'=l.sku_id::text AND a->>'quantity'=l.quantity::text AND a->'isCurrent'='true'::jsonb)) INTO used;
    ELSE
      SELECT EXISTS(SELECT 1 FROM naijue_erp.purchase_line l WHERE l.purchase_id=parent.target_id AND EXISTS(SELECT 1 FROM naijue_erp.sku selected_sku WHERE selected_sku.id=l.sku_id AND selected_sku.product_id=NEW.object_id AND selected_sku.color_id=(item->>'color_id')::uuid AND selected_sku.fit_id=(item->>'fit_id')::uuid)
        AND l.is_current AND l.quantity<>0 AND l.xmin::text::bigint=actual_xid AND EXISTS(SELECT 1 FROM jsonb_array_elements(pa.after_values->'lines') a
          WHERE a->>'id'=l.id::text AND a->>'skuId'=l.sku_id::text AND a->>'quantity'=l.quantity::text AND a->'isCurrent'='true'::jsonb)) INTO used;
    END IF;
    IF used IS NOT TRUE THEN RAISE EXCEPTION 'Every new SKU must belong to a color/fit pair selected by a nonzero actual parent SAVE line' USING ERRCODE='23514'; END IF;
  END LOOP;
  SELECT count(*) INTO barcode_count FROM naijue_erp.sku_barcode b JOIN naijue_erp.sku s ON s.id=b.sku_id WHERE s.created_operation_id=NEW.operation_id;
  IF NOT (NEW.after_values ? 'barcodes') THEN
    IF barcode_count<>0 THEN RAISE EXCEPTION 'DOCUMENT_APPEND_BARCODE_SET_MISMATCH' USING ERRCODE='23514'; END IF;
  ELSE
    IF jsonb_typeof(NEW.after_values->'barcodes') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'DOCUMENT_APPEND_BARCODE_SET_MISMATCH' USING ERRCODE='23514'; END IF;
    IF jsonb_array_length(NEW.after_values->'barcodes') NOT BETWEEN 1 AND 5000
      OR barcode_count<>jsonb_array_length(NEW.after_values->'barcodes')
      OR (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(NEW.after_values->'barcodes'))<>barcode_count
      OR (SELECT count(DISTINCT value->>'sku_id') FROM jsonb_array_elements(NEW.after_values->'barcodes'))<>barcode_count THEN
      RAISE EXCEPTION 'DOCUMENT_APPEND_BARCODE_SET_MISMATCH' USING ERRCODE='23514'; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(NEW.after_values->'barcodes') LOOP
      IF jsonb_typeof(item) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'DOCUMENT_APPEND_BARCODE_ROW_MISMATCH' USING ERRCODE='23514'; END IF;
      IF (SELECT count(*) FROM jsonb_object_keys(item))<>6 OR NOT item ?& ARRAY['id','barcode','sku_id','barcode_kind','scheme_id','enabled'] THEN RAISE EXCEPTION 'DOCUMENT_APPEND_BARCODE_ROW_MISMATCH' USING ERRCODE='23514'; END IF;
      SELECT to_jsonb(b) INTO actual FROM naijue_erp.sku_barcode b JOIN naijue_erp.sku s ON s.id=b.sku_id JOIN naijue_erp.product p ON p.id=s.product_id
        WHERE b.id=(item->>'id')::uuid AND s.product_id=NEW.object_id AND s.created_operation_id=NEW.operation_id
        AND s.xmin::text::bigint=actual_xid AND b.xmin::text::bigint=actual_xid AND b.barcode_kind='MAIN' AND b.enabled
        AND b.scheme_id=p.default_barcode_scheme_id;
      IF NOT FOUND OR actual IS DISTINCT FROM item THEN RAISE EXCEPTION 'DOCUMENT_APPEND_BARCODE_ROW_MISMATCH' USING ERRCODE='23514'; END IF;
      SELECT (CASE p.default_barcode_scheme_id::text
        WHEN 'c0b009e7-6f61-447a-b87e-ceea62711ec9' THEN '8'
        WHEN '82656465-2758-4be8-a965-412a971e9c4b' THEN '0'
        WHEN 'bc7ff32c-1025-4c30-8950-0b33a492c538' THEN '6'
        WHEN '48c4fe44-7521-44c1-a0e3-c547a1691028' THEN '2'
        WHEN '9c584ada-9d42-4159-9e51-208577657021' THEN '9'
        WHEN '0e70e45e-1a51-4d44-afe8-0002cf3fb7ef' THEN '5' ELSE NULL END)
        || CASE WHEN p.default_barcode_scheme_id='0e70e45e-1a51-4d44-afe8-0002cf3fb7ef' THEN CASE WHEN f.code ~ '^[0-9]+$' THEN f.code ELSE NULL END ELSE '' END
        || p.system_item_code || c.code || z.code INTO expected_raw
        FROM naijue_erp.sku s JOIN naijue_erp.product p ON p.id=s.product_id JOIN naijue_erp.color c ON c.id=s.color_id JOIN naijue_erp.fit f ON f.id=s.fit_id JOIN naijue_erp.size z ON z.id=s.size_id
        WHERE s.id=(item->>'sku_id')::uuid AND p.system_item_code IS NOT NULL AND btrim(p.system_item_code,js_trim_chars)<>'' AND btrim(c.code,js_trim_chars)<>'' AND btrim(z.code,js_trim_chars)<>'';
      IF expected_raw IS NULL OR (SELECT coalesce(sum(CASE WHEN codepoint>65535 THEN 2 ELSE 1 END),0)
        FROM (SELECT ascii(substr(expected_raw,i,1)) AS codepoint FROM generate_series(1,length(expected_raw)) AS g(i)) cp)>512
        OR EXISTS(SELECT 1 FROM (SELECT ascii(substr(expected_raw,i,1)) AS codepoint FROM generate_series(1,length(expected_raw)) AS g(i)) cp WHERE codepoint BETWEEN 1 AND 31 OR codepoint=127)
        OR item->>'barcode' IS DISTINCT FROM expected_raw THEN RAISE EXCEPTION 'DOCUMENT_APPEND_BARCODE_RAW_MISMATCH' USING ERRCODE='23514'; END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END $_$;
ALTER FUNCTION naijue_erp.validate_document_specification_commit() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.validate_unified_ordinary_operation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE a naijue_erp.audit_change%ROWTYPE; h jsonb; staff_id uuid; effects bigint; expected bigint; line_total numeric;
BEGIN
 IF NEW.target_type NOT IN ('SALES','TRANSFER','PURCHASE') THEN RETURN NULL; END IF;
 IF NEW.action='MIGRATE_DOCUMENT' THEN IF (CASE WHEN NEW.target_type='TRANSFER' AND current_setting('role')='erp_unified27_importer_2393dbc6db9581c2'
      THEN naijue_erp.standard_transfer_migration_reuse_v1(NEW.id,NULL::jsonb) ELSE false END) IS DISTINCT FROM true THEN
      PERFORM naijue_erp.assert_document_migration(NEW.id);
    END IF; RETURN NULL; END IF;
 SELECT * INTO STRICT a FROM naijue_erp.audit_change WHERE operation_id=NEW.id;
 IF NEW.target_type='SALES' THEN SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.sales_header x WHERE id=NEW.target_id;
 ELSIF NEW.target_type='TRANSFER' THEN SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.transfer_header x WHERE id=NEW.target_id;
 ELSE SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.purchase_header x WHERE id=NEW.target_id; END IF;
 SELECT ua.staff_id INTO STRICT staff_id FROM naijue_erp.user_account ua WHERE ua.id=NEW.actor_account_id;
 PERFORM naijue_erp.assert_unified_current_actor(NEW.actor_account_id,NEW.completed_at,NEW.target_type,NEW.target_id,NEW.action);
 IF a.object_type<>NEW.target_type OR a.object_id<>NEW.target_id OR a.action<>NEW.action OR a.actor_account_id<>NEW.actor_account_id
  OR h->>'status' IS DISTINCT FROM (CASE NEW.action WHEN 'APPROVE' THEN 'APPROVED' WHEN 'VOID' THEN 'VOID' ELSE 'DRAFT' END)
  OR a.occurred_at IS DISTINCT FROM NEW.completed_at OR a.new_version::text IS DISTINCT FROM h->>'version'
  OR NEW.result_data->>'version' IS DISTINCT FROM h->>'version' OR NEW.result_data->>'status' IS DISTINCT FROM h->>'status'
  OR (h->>'updated_at')::timestamptz IS DISTINCT FROM NEW.completed_at
  OR (NEW.action='APPROVE' AND (h->>'approved_by_account_id' IS DISTINCT FROM NEW.actor_account_id::text
    OR h->>'approved_by_staff_id' IS DISTINCT FROM staff_id::text OR (h->>'approved_at')::timestamptz IS DISTINCT FROM NEW.completed_at))
  OR (a.old_version IS NOT NULL AND (a.new_version<>a.old_version+1 OR (NEW.target_type IN ('SALES','PURCHASE') AND NEW.action IN ('APPROVE','UNAPPROVE','VOID')
     AND a.before_values->'header'->>'status' IS DISTINCT FROM (CASE NEW.action WHEN 'UNAPPROVE' THEN 'APPROVED' ELSE 'DRAFT' END))))
  OR (a.old_version IS NULL AND (NEW.action<>'SAVE' OR h->>'version'<>'1' OR h->>'created_by_account_id' IS DISTINCT FROM NEW.actor_account_id::text
    OR h->>'created_by_staff_id' IS DISTINCT FROM staff_id::text OR (h->>'created_at')::timestamptz IS DISTINCT FROM NEW.completed_at))
  OR NOT EXISTS(SELECT 1 FROM naijue_erp.operation_receipt WHERE id=NEW.id AND xmin::text::bigint=mod(pg_current_xact_id()::text::numeric,4294967296)::bigint)
  OR NOT EXISTS(SELECT 1 FROM naijue_erp.audit_change WHERE operation_id=NEW.id AND xmin::text::bigint=mod(pg_current_xact_id()::text::numeric,4294967296)::bigint) THEN
  RAISE EXCEPTION 'ordinary operation requires real current actor/time, exact final state and same-transaction audit/receipt' USING ERRCODE='23514'; END IF;
 IF NEW.target_type='SALES' THEN
  SELECT count(*) INTO expected FROM naijue_erp.sales_line WHERE sales_id=NEW.target_id AND is_current AND quantity<>0;
  SELECT count(*) INTO effects FROM naijue_erp.inventory_ledger WHERE operation_id=NEW.id;
  IF NEW.action IN ('APPROVE','UNAPPROVE') AND (effects<>expected OR EXISTS(SELECT 1 FROM naijue_erp.sales_line ln WHERE sales_id=NEW.target_id AND is_current AND quantity<>0
    AND NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE operation_id=NEW.id AND source_sales_line_id=ln.id AND endpoint='SALES_WAREHOUSE'
      AND quantity_delta::numeric=ln.quantity::numeric*CASE NEW.action WHEN 'APPROVE' THEN -1 ELSE 1 END))) THEN
   RAISE EXCEPTION 'ordinary sales requires exact nonzero source-line effects' USING ERRCODE='23514'; END IF;
 ELSIF NEW.target_type='PURCHASE' THEN
  SELECT count(*), coalesce(sum(line_amount),0) INTO expected, line_total
    FROM naijue_erp.purchase_line WHERE purchase_id=NEW.target_id AND is_current;
  IF expected=0 OR (h->>'total_amount')::numeric IS DISTINCT FROM line_total
    OR (h->>'business_type'='RETURN' AND EXISTS(SELECT 1 FROM naijue_erp.purchase_line WHERE purchase_id=NEW.target_id AND is_current AND quantity>0)) THEN
   RAISE EXCEPTION 'ordinary purchase requires nonempty lines matching total_amount and business_type' USING ERRCODE='23514'; END IF;
  SELECT count(*) INTO effects FROM naijue_erp.inventory_ledger WHERE operation_id=NEW.id;
  IF NEW.action IN ('APPROVE','UNAPPROVE') THEN
   IF effects<>expected OR EXISTS(SELECT 1 FROM naijue_erp.purchase_line ln WHERE purchase_id=NEW.target_id AND is_current AND quantity<>0
     AND NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE operation_id=NEW.id AND source_purchase_line_id=ln.id AND endpoint='PURCHASE_WAREHOUSE'
       AND quantity_delta::numeric=ln.quantity::numeric*CASE NEW.action WHEN 'APPROVE' THEN 1 ELSE -1 END)) THEN
    RAISE EXCEPTION 'ordinary purchase requires exact nonzero source-line effects' USING ERRCODE='23514'; END IF;
  ELSIF effects<>0 THEN
   RAISE EXCEPTION 'non-posting purchase action cannot emit inventory ledger effects' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NULL;
END $$;
ALTER FUNCTION naijue_erp.validate_unified_ordinary_operation() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.validate_ledger_receipt_source() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE r naijue_erp.operation_receipt%ROWTYPE; owner_id uuid;
BEGIN
  SELECT * INTO STRICT r FROM naijue_erp.operation_receipt WHERE id = NEW.operation_id;
  IF NEW.source_sales_line_id IS NOT NULL THEN
    SELECT sales_id INTO STRICT owner_id FROM naijue_erp.sales_line WHERE id = NEW.source_sales_line_id;
    IF r.target_type <> 'SALES' THEN RAISE EXCEPTION 'sales ledger requires sales receipt' USING ERRCODE = '23514'; END IF;
  ELSIF NEW.source_transfer_line_id IS NOT NULL THEN
    SELECT transfer_id INTO STRICT owner_id FROM naijue_erp.transfer_line WHERE id = NEW.source_transfer_line_id;
    IF r.target_type <> 'TRANSFER' THEN RAISE EXCEPTION 'transfer ledger requires transfer receipt' USING ERRCODE = '23514'; END IF;
  ELSE
    SELECT purchase_id INTO STRICT owner_id FROM naijue_erp.purchase_line WHERE id = NEW.source_purchase_line_id;
    IF r.target_type <> 'PURCHASE' THEN RAISE EXCEPTION 'purchase ledger requires purchase receipt' USING ERRCODE = '23514'; END IF;
  END IF;
  IF owner_id IS DISTINCT FROM r.target_id OR NEW.event_kind <> r.action
    OR NEW.source_document_version::text IS DISTINCT FROM r.result_data->>'version' THEN
    RAISE EXCEPTION 'ledger source kind target action or version differs from receipt' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION naijue_erp.validate_ledger_receipt_source() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.validate_exact_native_reversal() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE original naijue_erp.inventory_ledger%ROWTYPE;
BEGIN
  IF NEW.event_kind = 'UNAPPROVE' AND NEW.baseline_anchor_operation_id IS NULL THEN
    SELECT * INTO STRICT original FROM naijue_erp.inventory_ledger WHERE id = NEW.reverses_entry_id;
    IF original.event_kind <> 'APPROVE'
      OR original.source_sales_line_id IS DISTINCT FROM NEW.source_sales_line_id
      OR original.source_transfer_line_id IS DISTINCT FROM NEW.source_transfer_line_id
      OR original.source_purchase_line_id IS DISTINCT FROM NEW.source_purchase_line_id
      OR original.endpoint IS DISTINCT FROM NEW.endpoint OR original.warehouse_id <> NEW.warehouse_id OR original.sku_id <> NEW.sku_id
      OR original.business_date <> NEW.business_date OR original.quantity_delta::numeric + NEW.quantity_delta::numeric <> 0 THEN
      RAISE EXCEPTION 'reversal must match exact original native source and endpoint' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION naijue_erp.validate_exact_native_reversal() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.validate_unified_baseline_reversal() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE r naijue_erp.operation_receipt%ROWTYPE; a naijue_erp.audit_change%ROWTYPE; h jsonb; line jsonb; expected numeric; kind text; owner_id uuid; matches bigint;
BEGIN
 IF NEW.baseline_anchor_operation_id IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO STRICT r FROM naijue_erp.operation_receipt WHERE id=NEW.baseline_anchor_operation_id;
 SELECT * INTO STRICT a FROM naijue_erp.audit_change WHERE operation_id=r.id;
 kind:=CASE WHEN NEW.source_sales_line_id IS NOT NULL THEN 'SALES' WHEN NEW.source_transfer_line_id IS NOT NULL THEN 'TRANSFER' ELSE 'PURCHASE' END;
 IF kind='SALES' THEN SELECT sales_id INTO STRICT owner_id FROM naijue_erp.sales_line WHERE id=NEW.source_sales_line_id;
  SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.sales_header x WHERE id=owner_id FOR UPDATE;
 ELSIF kind='TRANSFER' THEN SELECT transfer_id INTO STRICT owner_id FROM naijue_erp.transfer_line WHERE id=NEW.source_transfer_line_id;
  SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.transfer_header x WHERE id=owner_id FOR UPDATE;
 ELSE SELECT purchase_id INTO STRICT owner_id FROM naijue_erp.purchase_line WHERE id=NEW.source_purchase_line_id;
  SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.purchase_header x WHERE id=owner_id FOR UPDATE;
 END IF;
 SELECT count(*),jsonb_agg(value)->0 INTO matches,line FROM jsonb_array_elements(a.after_values->'lines') WHERE value->>'id'=coalesce(NEW.source_sales_line_id,NEW.source_transfer_line_id,NEW.source_purchase_line_id)::text;
 expected:=CASE NEW.endpoint WHEN 'SALES_WAREHOUSE' THEN (line->>'quantity')::numeric WHEN 'FROM' THEN (line->>'quantity')::numeric WHEN 'TO' THEN -(line->>'quantity')::numeric WHEN 'PURCHASE_WAREHOUSE' THEN -(line->>'quantity')::numeric ELSE NULL END;
 IF NEW.event_kind<>'UNAPPROVE' OR NEW.reverses_entry_id IS NOT NULL OR r.action<>'MIGRATE_DOCUMENT' OR r.target_type<>kind OR r.target_id<>owner_id
   OR r.status<>'COMMITTED' OR a.action<>r.action OR a.actor_account_id<>r.actor_account_id OR a.object_id<>r.target_id OR a.object_type<>r.target_type
   OR a.occurred_at IS DISTINCT FROM r.completed_at OR a.old_version IS NOT NULL OR a.new_version::text IS DISTINCT FROM h->>'version'
   OR h->>'status'<>'APPROVED' OR h->>'stock_basis'<>'CUTOFF_HISTORY' OR a.after_values->'header'->>'status'<>'APPROVED'
   OR (h->>'version')::bigint+1<>NEW.source_document_version OR matches<>1 OR line->>'is_current'<>'true'
   OR line->>'sku_id' IS DISTINCT FROM NEW.sku_id::text OR a.after_values->'header'->>'business_date' IS DISTINCT FROM NEW.business_date::text
   OR NEW.quantity_delta::numeric IS DISTINCT FROM expected
   OR NEW.warehouse_id::text IS DISTINCT FROM (CASE NEW.endpoint WHEN 'SALES_WAREHOUSE' THEN a.after_values->'header'->>'warehouse_id'
       WHEN 'PURCHASE_WAREHOUSE' THEN a.after_values->'header'->>'warehouse_id'
       WHEN 'FROM' THEN a.after_values->'header'->>'from_warehouse_id' WHEN 'TO' THEN a.after_values->'header'->>'to_warehouse_id' END)
   OR a.after_values->'baseline'->>'state' IS DISTINCT FROM 'CONFIRMED'
   OR EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger WHERE (source_sales_line_id=NEW.source_sales_line_id OR source_transfer_line_id=NEW.source_transfer_line_id OR source_purchase_line_id=NEW.source_purchase_line_id)
       AND event_kind='APPROVE') THEN
  RAISE EXCEPTION 'baseline reversal must match exact first approved ordinary exposure, line, endpoint, quantity and version' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
ALTER FUNCTION naijue_erp.validate_unified_baseline_reversal() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.validate_purchase_effect() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE h naijue_erp.purchase_header%ROWTYPE; ln naijue_erp.purchase_line%ROWTYPE; original naijue_erp.inventory_ledger%ROWTYPE;
BEGIN
  SELECT * INTO STRICT ln FROM naijue_erp.purchase_line WHERE id = NEW.source_purchase_line_id;
  SELECT * INTO STRICT h FROM naijue_erp.purchase_header WHERE id = ln.purchase_id;
  IF NOT ln.is_current OR ln.sku_id <> NEW.sku_id OR h.warehouse_id <> NEW.warehouse_id
    OR h.business_date <> NEW.business_date OR h.version + 1 <> NEW.source_document_version
    OR (NEW.event_kind = 'APPROVE' AND h.status <> 'DRAFT') OR (NEW.event_kind = 'UNAPPROVE' AND h.status <> 'APPROVED')
    OR NEW.quantity_delta::numeric <> ln.quantity::numeric * (CASE NEW.event_kind WHEN 'APPROVE' THEN 1 ELSE -1 END) THEN
    RAISE EXCEPTION 'inconsistent runtime purchase source' USING ERRCODE = '23514';
  END IF;
  IF NEW.event_kind = 'UNAPPROVE' AND NEW.baseline_anchor_operation_id IS NULL THEN
    SELECT * INTO STRICT original FROM naijue_erp.inventory_ledger WHERE id = NEW.reverses_entry_id;
    IF original.event_kind <> 'APPROVE' OR original.source_purchase_line_id <> NEW.source_purchase_line_id
      OR original.warehouse_id <> NEW.warehouse_id OR original.sku_id <> NEW.sku_id
      OR original.source_document_version <> h.version OR original.quantity_delta::numeric + NEW.quantity_delta::numeric <> 0 THEN
      RAISE EXCEPTION 'invalid original runtime purchase reversal' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION naijue_erp.validate_purchase_effect() OWNER TO erp35_owner_20261110_r3;
GRANT EXECUTE ON FUNCTION naijue_erp.validate_purchase_effect() TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.validate_recorded_live_balance_commit() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE r naijue_erp.operation_receipt%ROWTYPE; final_row naijue_erp.inventory_balance%ROWTYPE;
  prior_quantity numeric; prior_version numeric; total numeric; effects bigint;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger WHERE operation_id=NEW.last_operation_id
    AND warehouse_id=NEW.warehouse_id AND sku_id=NEW.sku_id AND event_kind IN ('APPROVE','UNAPPROVE')
    AND quantity_before IS NOT NULL AND quantity_after IS NOT NULL) THEN RETURN NULL; END IF;
  SELECT * INTO STRICT r FROM naijue_erp.operation_receipt WHERE id=NEW.last_operation_id
    AND xmin::text::bigint=mod(pg_current_xact_id()::text::numeric,4294967296)::bigint;
  IF r.target_type NOT IN ('SALES','TRANSFER','PURCHASE') OR r.action NOT IN ('APPROVE','UNAPPROVE') OR r.status<>'COMMITTED'
    OR EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger WHERE operation_id=r.id
      AND warehouse_id=NEW.warehouse_id AND sku_id=NEW.sku_id
      AND (event_kind<>r.action OR quantity_before IS NULL OR quantity_after IS NULL OR posted_at IS DISTINCT FROM r.completed_at))
  THEN RAISE EXCEPTION 'Exact new native receipt and recorded current operation required' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.last_operation_id IS NOT DISTINCT FROM NEW.last_operation_id THEN RETURN NULL; END IF;
    prior_quantity:=OLD.quantity::numeric; prior_version:=OLD.version::numeric;
  ELSE
    prior_quantity:=0; prior_version:=0;
    IF EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger WHERE warehouse_id=NEW.warehouse_id
      AND sku_id=NEW.sku_id AND operation_id<>NEW.last_operation_id) THEN
      RAISE EXCEPTION 'A previously used key cannot be rebuilt as zero' USING ERRCODE='23514'; END IF;
  END IF;
  SELECT sum(quantity_delta::numeric),count(*) INTO total,effects FROM naijue_erp.inventory_ledger
    WHERE operation_id=r.id AND warehouse_id=NEW.warehouse_id AND sku_id=NEW.sku_id;
  SELECT * INTO STRICT final_row FROM naijue_erp.inventory_balance WHERE warehouse_id=NEW.warehouse_id AND sku_id=NEW.sku_id;
  IF effects=0 OR final_row.quantity::numeric IS DISTINCT FROM prior_quantity+total
    OR final_row.version::numeric IS DISTINCT FROM prior_version+effects
    OR final_row.last_operation_id IS DISTINCT FROM r.id OR final_row.updated_at IS DISTINCT FROM r.completed_at THEN
    RAISE EXCEPTION 'Recorded live balance differs from exact current operation total/version' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
ALTER FUNCTION naijue_erp.validate_recorded_live_balance_commit() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.validate_sparse_balance_commit() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE r naijue_erp.operation_receipt%ROWTYPE; final_row naijue_erp.inventory_balance%ROWTYPE; baseline naijue_erp.inventory_ledger%ROWTYPE;
  b naijue_erp.import_batch%ROWTYPE; a naijue_erp.audit_change%ROWTYPE; total numeric; effects bigint;
BEGIN
  -- ORDINARY_KNOWN_BALANCE_validate_sparse_balance_commit_BEGIN
  IF TG_OP='INSERT' AND current_user='erp_unified27_runtime_2393dbc6db9581c2' THEN
    IF naijue_erp.standard_business_ready() IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'STANDARD_PUBLICATION_REQUIRED' USING ERRCODE='23514'; END IF;
    SELECT * INTO STRICT r FROM naijue_erp.operation_receipt WHERE id=NEW.last_operation_id;
    IF naijue_erp.standard_inventory_key_proof(NEW.warehouse_id,NEW.sku_id)->>'state' IS DISTINCT FROM 'EXPLICIT_ZERO'
      OR r.target_type NOT IN ('SALES','TRANSFER','PURCHASE') OR r.action NOT IN ('APPROVE','UNAPPROVE') OR r.status<>'COMMITTED'
    THEN RAISE EXCEPTION 'STANDARD_FIRST_SCOPE_BALANCE_REQUIRED' USING ERRCODE='23514'; END IF;
    SELECT coalesce(sum(l.quantity_delta::numeric),0),count(*) INTO total,effects FROM naijue_erp.inventory_ledger l WHERE l.operation_id=r.id AND l.warehouse_id=NEW.warehouse_id AND l.sku_id=NEW.sku_id;
    SELECT * INTO STRICT final_row FROM naijue_erp.inventory_balance WHERE warehouse_id=NEW.warehouse_id AND sku_id=NEW.sku_id;
    IF effects=0 OR final_row.quantity::numeric IS DISTINCT FROM total OR final_row.version::numeric IS DISTINCT FROM effects OR final_row.last_operation_id IS DISTINCT FROM r.id OR final_row.updated_at IS DISTINCT FROM r.completed_at
    THEN RAISE EXCEPTION 'STANDARD_FIRST_SCOPE_REAL_EFFECT_DIFFERS' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  -- ORDINARY_KNOWN_BALANCE_validate_sparse_balance_commit_END
  SELECT * INTO STRICT r FROM naijue_erp.operation_receipt WHERE id = NEW.last_operation_id;
  IF TG_OP='INSERT' AND NEW.quantity=0 AND r.target_type='IMPORT' AND r.action='IMPORT_CHUNK'
     AND r.result_data->>'phase'='KEYS' AND EXISTS(SELECT 1 FROM naijue_erp.audit_change x
       WHERE x.operation_id=r.id AND x.after_values ? 'whole_package_v2') THEN
    SELECT * INTO STRICT a FROM naijue_erp.audit_change WHERE operation_id=r.id;
    PERFORM naijue_erp.standard_whole_package_validate_context_v2((a.after_values->'whole_package_v2'->>'root_operation')::uuid,false);
    IF r.status IS DISTINCT FROM 'COMMITTED' OR r.completed_at IS DISTINCT FROM NEW.updated_at
      OR NEW.version IS DISTINCT FROM 1 OR NEW.last_operation_id IS DISTINCT FROM r.id
      OR a.actor_account_id IS DISTINCT FROM r.actor_account_id OR a.object_id IS DISTINCT FROM r.target_id
      OR a.occurred_at IS DISTINCT FROM r.completed_at
      OR (SELECT count(*) FROM pg_catalog.jsonb_array_elements(a.after_values->'records') item
          WHERE item->>'target_type'='INVENTORY_KEY' AND item->'fields'->>'warehouse_id'=NEW.warehouse_id::text
            AND item->'fields'->>'sku_id'=NEW.sku_id::text AND item->'fields'->>'quantity'='0'
            AND item->>'ledger_entry_id' IS NULL
            AND EXISTS(SELECT 1 FROM naijue_erp.import_record src
              WHERE src.id=(item->>'id')::uuid AND src.import_batch_id=r.target_id
                AND src.target_type='INVENTORY_KEY' AND src.status='IMPORTED'
                AND src.target_id=naijue_erp.standard_inventory_key_id(NEW.warehouse_id,NEW.sku_id)
                AND naijue_erp.standard_import_record_proof(src.id)->>'operation_id'=r.id::text))<>1
      OR EXISTS(SELECT 1 FROM naijue_erp.inventory_ledger l WHERE l.warehouse_id=NEW.warehouse_id AND l.sku_id=NEW.sku_id)
      OR NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_balance q WHERE q.warehouse_id=NEW.warehouse_id AND q.sku_id=NEW.sku_id
         AND q.quantity=0 AND q.version=1 AND q.last_operation_id=r.id AND q.updated_at=r.completed_at)
    THEN RAISE EXCEPTION 'STANDARD_EXPLICIT_ZERO_BALANCE_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  IF r.target_type IN ('HISTORY_SALES','HISTORY_TRANSFER') THEN
    RAISE EXCEPTION 'FRESH35_HISTORICAL_BALANCE_RETIRED' USING ERRCODE='23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF r.target_type = 'IMPORT' THEN RAISE EXCEPTION 'an import receipt cannot overwrite existing stock' USING ERRCODE = '23514'; END IF;
    RETURN NULL;
  END IF;
  IF r.target_type IN ('SALES', 'TRANSFER', 'PURCHASE') THEN
    IF r.action NOT IN ('APPROVE','UNAPPROVE') OR r.status <> 'COMMITTED' OR NOT naijue_erp.inventory_runtime_key_admitted(NEW.warehouse_id, NEW.sku_id) THEN
      RAISE EXCEPTION 'first native balance requires published runtime approval' USING ERRCODE = '23514'; END IF;
    SELECT * INTO STRICT b FROM naijue_erp.import_batch WHERE status = 'IMPORTED' AND inventory_mode = 'CUTOFF_STOCK_BASELINE';
    IF b.mapping_version='STANDARD_INITIAL_EXPLICIT_KEYS_V1' THEN
      IF NOT naijue_erp.standard_business_ready() OR (naijue_erp.standard_inventory_key_proof(NEW.warehouse_id,NEW.sku_id)->>'state' NOT IN ('EXPLICIT_ZERO')
        AND NOT EXISTS(SELECT 1 FROM naijue_erp.inventory_key_admission(NEW.warehouse_id,NEW.sku_id) k WHERE k.admitted AND (k.warehouse_basis='POST_CUTOFF_CREATED' OR k.sku_basis='POST_CUTOFF_CREATED')))
       THEN RAISE EXCEPTION 'STANDARD_FIRST_BALANCE_REQUIRES_PROVEN_ZERO_OR_NATIVE_CREATION' USING ERRCODE='23514'; END IF;
    ELSE
      IF b.completed_at IS NULL OR (b.checkpoint->>'sequence')::bigint <= 0
        OR b.checkpoint->'expected'->>'IMPORT_BATCH' IS DISTINCT FROM '1'
        OR b.checkpoint->'counts' IS DISTINCT FROM b.checkpoint->'expected'
        OR (b.checkpoint->>'cursor')::numeric IS DISTINCT FROM
          (b.checkpoint->'counts'->>'WAREHOUSE')::numeric + (b.checkpoint->'counts'->>'SKU')::numeric
          + (b.checkpoint->'counts'->>'INVENTORY_LEDGER')::numeric + (b.checkpoint->'counts'->>'IMPORT_BATCH')::numeric
        OR NOT EXISTS (SELECT 1 FROM naijue_erp.import_record WHERE import_batch_id = b.id AND status = 'IMPORTED'
          AND target_type = 'IMPORT_BATCH' AND target_id = b.id AND source_entity_type = 'INVENTORY_SCOPE_APPROVAL'
          AND source_key = 'FINAL_COMPLETE_SCOPE'
          AND decision_reason = 'COMPLETE_SCOPE;ABSENT_IS_ZERO;ALL_FILES_VERIFIED;FINAL_DELTA_VERIFIED;NO_UNRESOLVED_EXCEPTIONS'
          AND source_record_hash = b.source_hash AND source_file_ref = b.source_manifest_ref) THEN
        RAISE EXCEPTION 'first native balance requires complete immutable publication' USING ERRCODE = '23514'; END IF;
    END IF;
    SELECT * INTO STRICT a FROM naijue_erp.audit_change WHERE operation_id = r.id;
    IF a.object_type IS DISTINCT FROM r.target_type OR a.object_id IS DISTINCT FROM r.target_id
      OR a.action IS DISTINCT FROM r.action OR a.actor_account_id IS DISTINCT FROM r.actor_account_id
      OR a.new_version::text IS DISTINCT FROM r.result_data->>'version' OR a.old_version + 1 IS DISTINCT FROM a.new_version THEN
      RAISE EXCEPTION 'first native balance requires exact native receipt and audit' USING ERRCODE = '23514'; END IF;
    IF (r.target_type = 'SALES' AND NOT EXISTS (SELECT 1 FROM naijue_erp.sales_header h WHERE h.id = r.target_id
        AND h.status = CASE r.action WHEN 'APPROVE' THEN 'APPROVED' ELSE 'DRAFT' END AND h.version = a.new_version))
      OR (r.target_type = 'TRANSFER' AND NOT EXISTS (SELECT 1 FROM naijue_erp.transfer_header h WHERE h.id = r.target_id
        AND h.status = CASE r.action WHEN 'APPROVE' THEN 'APPROVED' ELSE 'DRAFT' END AND h.version = a.new_version))
      OR (r.target_type = 'PURCHASE' AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header h WHERE h.id = r.target_id
        AND h.status = CASE r.action WHEN 'APPROVE' THEN 'APPROVED' ELSE 'DRAFT' END AND h.version = a.new_version)) THEN
      RAISE EXCEPTION 'first native balance cannot use cutoff history or another document' USING ERRCODE = '23514'; END IF;
    IF EXISTS (SELECT 1 FROM naijue_erp.inventory_ledger WHERE warehouse_id = NEW.warehouse_id AND sku_id = NEW.sku_id AND operation_id <> r.id)
      OR EXISTS (SELECT 1 FROM naijue_erp.inventory_ledger l
        LEFT JOIN naijue_erp.sales_line sl ON sl.id = l.source_sales_line_id
        LEFT JOIN naijue_erp.transfer_line tl ON tl.id = l.source_transfer_line_id
        LEFT JOIN naijue_erp.purchase_line pl ON pl.id = l.source_purchase_line_id
        WHERE l.operation_id = r.id AND l.warehouse_id = NEW.warehouse_id AND l.sku_id = NEW.sku_id
          AND (l.event_kind <> r.action OR l.reverses_entry_id IS NOT NULL OR (r.action='UNAPPROVE' AND l.baseline_anchor_operation_id IS NULL) OR (r.action='APPROVE' AND l.baseline_anchor_operation_id IS NOT NULL) OR l.source_import_batch_id IS NOT NULL
            OR l.source_document_version IS DISTINCT FROM a.new_version OR l.posted_at IS DISTINCT FROM r.completed_at
            OR (r.target_type = 'SALES' AND (sl.sales_id IS DISTINCT FROM r.target_id OR l.source_transfer_line_id IS NOT NULL OR l.source_purchase_line_id IS NOT NULL))
            OR (r.target_type = 'TRANSFER' AND (tl.transfer_id IS DISTINCT FROM r.target_id OR l.source_sales_line_id IS NOT NULL OR l.source_purchase_line_id IS NOT NULL))
            OR (r.target_type = 'PURCHASE' AND (pl.purchase_id IS DISTINCT FROM r.target_id OR l.source_sales_line_id IS NOT NULL OR l.source_transfer_line_id IS NOT NULL)))) THEN
      RAISE EXCEPTION 'first native balance requires only exact new operation effects' USING ERRCODE = '23514'; END IF;
    SELECT COALESCE(SUM(quantity_delta::numeric), 0), COUNT(*) INTO total, effects FROM naijue_erp.inventory_ledger
      WHERE operation_id = r.id AND warehouse_id = NEW.warehouse_id AND sku_id = NEW.sku_id;
    SELECT * INTO STRICT final_row FROM naijue_erp.inventory_balance WHERE warehouse_id = NEW.warehouse_id AND sku_id = NEW.sku_id;
    IF effects = 0 OR final_row.quantity::numeric IS DISTINCT FROM total OR final_row.version::numeric IS DISTINCT FROM effects
      OR final_row.last_operation_id IS DISTINCT FROM r.id OR final_row.updated_at IS DISTINCT FROM r.completed_at THEN
      RAISE EXCEPTION 'first native balance must equal exact cumulative operation delta and effect count' USING ERRCODE = '23514'; END IF;
    RETURN NULL;
  END IF;
  IF r.target_type <> 'IMPORT' OR r.action <> 'IMPORT_CHUNK' THEN
    RAISE EXCEPTION 'unsupported fresh balance receipt' USING ERRCODE = '23514'; END IF;
  SELECT * INTO STRICT baseline FROM naijue_erp.inventory_ledger WHERE operation_id = r.id
    AND warehouse_id = NEW.warehouse_id AND sku_id = NEW.sku_id AND event_kind = 'CUTOFF_BASELINE';
  SELECT * INTO STRICT final_row FROM naijue_erp.inventory_balance WHERE warehouse_id = NEW.warehouse_id AND sku_id = NEW.sku_id;
  IF final_row.quantity IS DISTINCT FROM baseline.quantity_delta OR final_row.version <> 1
    OR final_row.last_operation_id IS DISTINCT FROM r.id OR final_row.updated_at IS DISTINCT FROM r.completed_at
    OR baseline.source_import_batch_id IS DISTINCT FROM r.target_id THEN
    RAISE EXCEPTION 'fresh baseline balance requires its exact nonzero real import effect' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION naijue_erp.validate_sparse_balance_commit() OWNER TO erp35_owner_20261110_r3;

DROP TRIGGER IF EXISTS purchase_header_provenance ON naijue_erp.purchase_header;
CREATE TRIGGER purchase_header_provenance
    BEFORE INSERT OR DELETE OR UPDATE ON naijue_erp.purchase_header
    FOR EACH ROW EXECUTE FUNCTION naijue_erp.guard_unified_document();

DROP TRIGGER IF EXISTS purchase_runtime_number ON naijue_erp.purchase_header;
CREATE TRIGGER purchase_runtime_number
    BEFORE INSERT OR UPDATE ON naijue_erp.purchase_header
    FOR EACH ROW EXECUTE FUNCTION naijue_erp.guard_runtime_document_number();

DROP TRIGGER IF EXISTS purchase_line_owner ON naijue_erp.purchase_line;
CREATE TRIGGER purchase_line_owner
    BEFORE DELETE OR UPDATE ON naijue_erp.purchase_line
    FOR EACH ROW EXECUTE FUNCTION naijue_erp.keep_purchase_line_owner();

DROP TRIGGER IF EXISTS purchase_line_retained_reference ON naijue_erp.purchase_line;
CREATE TRIGGER purchase_line_retained_reference
    BEFORE INSERT OR UPDATE ON naijue_erp.purchase_line
    FOR EACH ROW EXECUTE FUNCTION naijue_erp.guard_retained_catalogue_reference();

DROP TRIGGER IF EXISTS unified_ordinary_operation_consistency ON naijue_erp.operation_receipt;
CREATE CONSTRAINT TRIGGER unified_ordinary_operation_consistency
    AFTER INSERT ON naijue_erp.operation_receipt
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
    WHEN ((new.target_type = ANY (ARRAY['SALES'::text, 'TRANSFER'::text, 'PURCHASE'::text])))
    EXECUTE FUNCTION naijue_erp.validate_unified_ordinary_operation();

DROP TRIGGER IF EXISTS validate_purchase_ledger_source ON naijue_erp.inventory_ledger;
CREATE TRIGGER validate_purchase_ledger_source
    BEFORE INSERT ON naijue_erp.inventory_ledger
    FOR EACH ROW WHEN ((new.source_purchase_line_id IS NOT NULL))
    EXECUTE FUNCTION naijue_erp.validate_purchase_effect();

ALTER TABLE naijue_erp.purchase_header ENABLE ROW LEVEL SECURITY;
ALTER TABLE naijue_erp.purchase_line ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.purchase_header;
CREATE POLICY standard_published_runtime ON naijue_erp.purchase_header
    TO erp_unified27_runtime_2393dbc6db9581c2
    USING ((( SELECT naijue_erp.standard_business_ready() AS standard_business_ready)
        AND ((import_batch_id IS NULL) OR (import_batch_id = ANY (ARRAY( SELECT b.id FROM naijue_erp.import_batch b WHERE (b.status = 'IMPORTED'::text)))))))
    WITH CHECK ((naijue_erp.standard_business_ready()
        AND ((import_batch_id IS NULL) OR (import_batch_id = ANY (ARRAY( SELECT b.id FROM naijue_erp.import_batch b WHERE (b.status = 'IMPORTED'::text)))))));

DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.purchase_line;
CREATE POLICY standard_published_runtime ON naijue_erp.purchase_line
    TO erp_unified27_runtime_2393dbc6db9581c2
    USING ((( SELECT naijue_erp.standard_business_ready() AS standard_business_ready)
        AND (purchase_id IN ( SELECT h.id FROM naijue_erp.purchase_header h))))
    WITH CHECK ((naijue_erp.standard_business_ready()
        AND (purchase_id IN ( SELECT h.id FROM naijue_erp.purchase_header h))));

REVOKE ALL ON TABLE naijue_erp.purchase_header FROM PUBLIC;
REVOKE ALL ON TABLE naijue_erp.purchase_line FROM PUBLIC;
REVOKE ALL ON SEQUENCE naijue_erp.runtime_purchase_document_number_seq FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE ON TABLE naijue_erp.purchase_header TO erp_unified27_runtime_2393dbc6db9581c2;
GRANT SELECT, INSERT, UPDATE ON TABLE naijue_erp.purchase_line TO erp_unified27_runtime_2393dbc6db9581c2;
GRANT SELECT, USAGE, UPDATE ON SEQUENCE naijue_erp.runtime_purchase_document_number_seq TO erp_unified27_runtime_2393dbc6db9581c2;

DO $$
BEGIN
  IF to_regprocedure('naijue_erp.sync_finance_purchase_bridge_supplier()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS sync_finance_purchase_bridge_supplier ON naijue_erp.purchase_header;
    CREATE TRIGGER sync_finance_purchase_bridge_supplier
      AFTER UPDATE OF supplier_id ON naijue_erp.purchase_header
      FOR EACH ROW
      WHEN (OLD.supplier_id IS DISTINCT FROM NEW.supplier_id)
      EXECUTE FUNCTION naijue_erp.sync_finance_purchase_bridge_supplier();
  END IF;
END $$;

COMMIT;
