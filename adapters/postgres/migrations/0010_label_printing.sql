-- Idempotent migration: Label Printing (.btw template repository, size-group default
-- offline model/spec mappings, and per-product fit+size overrides).
-- Keeps existing product/SKU/barcode/inventory tables untouched.

BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE TABLE IF NOT EXISTS naijue_erp.label_template (
    id uuid NOT NULL,
    product_id uuid NOT NULL,
    label_kind text NOT NULL,
    file_name text NOT NULL,
    care_width text,
    sha256 text NOT NULL,
    byte_size integer NOT NULL,
    btw_bytes bytea NOT NULL,
    detected_fields jsonb NOT NULL DEFAULT '{}'::jsonb,
    version integer NOT NULL DEFAULT 1,
    updated_by_account_id uuid NOT NULL,
    updated_at timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT label_template_pkey PRIMARY KEY (id),
    CONSTRAINT label_template_product_kind_key UNIQUE (product_id, label_kind),
    CONSTRAINT label_template_kind_check CHECK (label_kind = ANY (ARRAY['PRICE_TAG'::text, 'CARE_LABEL'::text])),
    CONSTRAINT label_template_file_name_check CHECK (length(btrim(file_name)) > 0),
    CONSTRAINT label_template_care_width_check CHECK (
        (label_kind = 'PRICE_TAG'::text AND care_width IS NULL)
        OR (label_kind = 'CARE_LABEL'::text AND (care_width IS NULL OR length(btrim(care_width)) > 0))
    ),
    CONSTRAINT label_template_sha256_check CHECK (sha256 ~ '^[a-f0-9]{64}$'::text),
    CONSTRAINT label_template_byte_size_check CHECK (byte_size > 0 AND byte_size <= 5242880),
    CONSTRAINT label_template_version_check CHECK (version > 0),
    CONSTRAINT label_template_product_id_fkey FOREIGN KEY (product_id) REFERENCES naijue_erp.product(id),
    CONSTRAINT label_template_updated_by_fkey FOREIGN KEY (updated_by_account_id) REFERENCES naijue_erp.user_account(id)
);
CREATE INDEX IF NOT EXISTS label_template_kind_updated_idx
    ON naijue_erp.label_template (label_kind, updated_at DESC);

CREATE TABLE IF NOT EXISTS naijue_erp.label_size_default_mapping (
    id uuid NOT NULL,
    size_group_id uuid NOT NULL,
    fit_id uuid,
    garment_scope text NOT NULL DEFAULT 'ALL'::text,
    size_id uuid NOT NULL,
    offline_model text NOT NULL DEFAULT ''::text,
    offline_spec text NOT NULL DEFAULT ''::text,
    updated_by_account_id uuid NOT NULL,
    updated_at timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT label_size_default_mapping_pkey PRIMARY KEY (id),
    CONSTRAINT label_size_default_scope_check CHECK (garment_scope = ANY (ARRAY['ALL'::text, 'TOP'::text, 'BOTTOM'::text])),
    CONSTRAINT label_size_default_group_fkey FOREIGN KEY (size_group_id) REFERENCES naijue_erp.size_group(id),
    CONSTRAINT label_size_default_fit_fkey FOREIGN KEY (fit_id) REFERENCES naijue_erp.fit(id),
    CONSTRAINT label_size_default_size_fkey FOREIGN KEY (size_id) REFERENCES naijue_erp.size(id),
    CONSTRAINT label_size_default_updated_by_fkey FOREIGN KEY (updated_by_account_id) REFERENCES naijue_erp.user_account(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS label_size_default_unique_idx
    ON naijue_erp.label_size_default_mapping (
        size_group_id,
        COALESCE(fit_id, '00000000-0000-0000-0000-000000000000'::uuid),
        garment_scope,
        size_id
    );

CREATE TABLE IF NOT EXISTS naijue_erp.label_product_size_override (
    id uuid NOT NULL,
    product_id uuid NOT NULL,
    fit_id uuid NOT NULL,
    size_id uuid NOT NULL,
    offline_model text NOT NULL DEFAULT ''::text,
    offline_spec text NOT NULL DEFAULT ''::text,
    updated_by_account_id uuid NOT NULL,
    updated_at timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT label_product_size_override_pkey PRIMARY KEY (id),
    CONSTRAINT label_product_size_override_key UNIQUE (product_id, fit_id, size_id),
    CONSTRAINT label_product_size_override_product_fkey FOREIGN KEY (product_id) REFERENCES naijue_erp.product(id),
    CONSTRAINT label_product_size_override_fit_fkey FOREIGN KEY (fit_id) REFERENCES naijue_erp.fit(id),
    CONSTRAINT label_product_size_override_size_fkey FOREIGN KEY (size_id) REFERENCES naijue_erp.size(id),
    CONSTRAINT label_product_size_override_updated_by_fkey FOREIGN KEY (updated_by_account_id) REFERENCES naijue_erp.user_account(id)
);
CREATE INDEX IF NOT EXISTS label_product_size_override_product_idx
    ON naijue_erp.label_product_size_override (product_id, fit_id);

ALTER TABLE naijue_erp.label_template ENABLE ROW LEVEL SECURITY;
ALTER TABLE naijue_erp.label_size_default_mapping ENABLE ROW LEVEL SECURITY;
ALTER TABLE naijue_erp.label_product_size_override ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.label_template;
CREATE POLICY standard_published_runtime ON naijue_erp.label_template TO erp_unified27_runtime_2393dbc6db9581c2
    USING ((SELECT naijue_erp.standard_business_ready()))
    WITH CHECK (naijue_erp.standard_business_ready());

DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.label_size_default_mapping;
CREATE POLICY standard_published_runtime ON naijue_erp.label_size_default_mapping TO erp_unified27_runtime_2393dbc6db9581c2
    USING ((SELECT naijue_erp.standard_business_ready()))
    WITH CHECK (naijue_erp.standard_business_ready());

DROP POLICY IF EXISTS standard_published_runtime ON naijue_erp.label_product_size_override;
CREATE POLICY standard_published_runtime ON naijue_erp.label_product_size_override TO erp_unified27_runtime_2393dbc6db9581c2
    USING ((SELECT naijue_erp.standard_business_ready()))
    WITH CHECK (naijue_erp.standard_business_ready());

REVOKE ALL ON TABLE
    naijue_erp.label_template,
    naijue_erp.label_size_default_mapping,
    naijue_erp.label_product_size_override
FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    naijue_erp.label_template,
    naijue_erp.label_size_default_mapping,
    naijue_erp.label_product_size_override
TO erp_unified27_runtime_2393dbc6db9581c2;

COMMIT;
