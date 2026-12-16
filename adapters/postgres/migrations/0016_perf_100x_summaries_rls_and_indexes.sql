-- Idempotent migration (zero-lock on already-converged re-runs):
-- 1. Enable RLS + runtime policies on sales_performance_wecom_config & sales_performance_wecom_log.
-- 2. Trigger-maintained O(1) party_balance_summary (CUSTOMER & SUPPLIER net_receivable + tx_count)
--    and O(1) customer_product_last_deal (per-customer last approved deal_price & business_date),
--    with O(1) lock_customer_credit_on_status_change() lookup and inline zero-diff self-audit.
-- 3. Covering B-tree partial indexes for date-range sales/transfers/settlements/finance documents
--    and optional pg_trgm GIN indexes for ILIKE '%keyword%' substring searches.

BEGIN ISOLATION LEVEL READ COMMITTED;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'naijue_erp' AND c.relname = 'sales_performance_wecom_config' AND c.relrowsecurity) THEN
    ALTER TABLE naijue_erp.sales_performance_wecom_config ENABLE ROW LEVEL SECURITY;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'naijue_erp' AND c.relname = 'sales_performance_wecom_log' AND c.relrowsecurity) THEN
    ALTER TABLE naijue_erp.sales_performance_wecom_log ENABLE ROW LEVEL SECURITY;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = 'naijue_erp.sales_performance_wecom_config'::regclass AND polname = 'standard_published_runtime') THEN
    CREATE POLICY standard_published_runtime ON naijue_erp.sales_performance_wecom_config FOR ALL TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready());
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = 'naijue_erp.sales_performance_wecom_log'::regclass AND polname = 'standard_published_runtime') THEN
    CREATE POLICY standard_published_runtime ON naijue_erp.sales_performance_wecom_log FOR ALL TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready())) WITH CHECK (naijue_erp.standard_business_ready());
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sales_header_approved_date_hall ON naijue_erp.sales_header (business_date, hall_id, id) INCLUDE (business_type, net_due, order_discount, customer_id) WHERE status = 'APPROVED';
CREATE INDEX IF NOT EXISTS idx_sales_line_current_sales_covering ON naijue_erp.sales_line (sales_id, line_no) INCLUDE (sku_id, quantity, is_gift, line_amount, allocated_discount, deal_price) WHERE is_current = true;
CREATE INDEX IF NOT EXISTS idx_sales_settlement_sales_covering ON naijue_erp.sales_settlement (sales_id) INCLUDE (direction, amount);
CREATE INDEX IF NOT EXISTS idx_transfer_header_approved_to_wh_date ON naijue_erp.transfer_header (to_warehouse_id, business_date DESC, id) INCLUDE (from_warehouse_id) WHERE status = 'APPROVED';
CREATE INDEX IF NOT EXISTS idx_transfer_line_current_pos_sku ON naijue_erp.transfer_line (transfer_id) INCLUDE (sku_id, quantity) WHERE is_current = true AND quantity > 0;
CREATE INDEX IF NOT EXISTS idx_finance_doc_approved_party ON naijue_erp.finance_document (party_kind, party_id, business_date) INCLUDE (doc_kind, adjust_direction, total_amount, discount_amount) WHERE status = 'APPROVED' AND party_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_finance_doc_settlement_doc_covering ON naijue_erp.finance_document_settlement (document_id) INCLUDE (amount);
CREATE INDEX IF NOT EXISTS idx_purchase_header_supplier_number ON naijue_erp.purchase_header (supplier_id, number, created_at ASC NULLS LAST, id ASC) INCLUDE (status, total_amount);

DO $$
DECLARE v_ext_schema text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_available_extensions WHERE name = 'pg_trgm') THEN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
    SELECT n.nspname INTO v_ext_schema FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_trgm';
    IF v_ext_schema IS NOT NULL THEN
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_product_code_trgm ON naijue_erp.product USING gin (product_code %I.gin_trgm_ops) WHERE deleted_at IS NULL', v_ext_schema);
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_product_name_trgm ON naijue_erp.product USING gin (name %I.gin_trgm_ops) WHERE deleted_at IS NULL', v_ext_schema);
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_customer_code_trgm ON naijue_erp.customer USING gin (code %I.gin_trgm_ops)', v_ext_schema);
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_customer_name_trgm ON naijue_erp.customer USING gin (name %I.gin_trgm_ops)', v_ext_schema);
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_supplier_code_trgm ON naijue_erp.supplier USING gin (code %I.gin_trgm_ops)', v_ext_schema);
      EXECUTE format('CREATE INDEX IF NOT EXISTS idx_supplier_name_trgm ON naijue_erp.supplier USING gin (name %I.gin_trgm_ops)', v_ext_schema);
    END IF;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS naijue_erp.party_balance_summary (
  party_kind text NOT NULL CHECK (party_kind IN ('CUSTOMER', 'SUPPLIER')),
  party_id uuid NOT NULL,
  net_receivable numeric NOT NULL DEFAULT 0,
  tx_count integer NOT NULL DEFAULT 0,
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (party_kind, party_id)
);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_class c ON c.oid = a.attrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'naijue_erp' AND c.relname = 'party_balance_summary' AND a.attname = 'net_receivable' AND a.atttypmod <> -1) THEN
    ALTER TABLE naijue_erp.party_balance_summary ALTER COLUMN net_receivable TYPE numeric;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace JOIN pg_catalog.pg_roles r ON r.oid = c.relowner WHERE n.nspname = 'naijue_erp' AND c.relname = 'party_balance_summary' AND r.rolname <> 'erp35_owner_20261110_r3') THEN
    ALTER TABLE naijue_erp.party_balance_summary OWNER TO erp35_owner_20261110_r3;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION naijue_erp.recompute_party_balance_summary(p_party_kind text, p_party_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE v_net numeric := 0; v_cnt integer := 0;
BEGIN
  IF p_party_id IS NULL OR p_party_kind NOT IN ('CUSTOMER', 'SUPPLIER') THEN RETURN; END IF;
  LOCK TABLE naijue_erp.party_balance_summary IN ROW EXCLUSIVE MODE;
  PERFORM pg_advisory_xact_lock(hashtextextended('naijue:party-balance:' || p_party_kind || ':' || p_party_id::text, 0));
  IF p_party_kind = 'CUSTOMER' THEN
    WITH m AS (
      SELECT op.net_receivable::numeric AS net_delta FROM naijue_erp.finance_opening_party op WHERE op.party_kind = 'CUSTOMER' AND op.party_id = p_party_id
      UNION ALL
      SELECT (h.net_due - ss.settled)::numeric
      FROM naijue_erp.sales_header h
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(CASE WHEN s.direction = 'REFUND' THEN -s.amount ELSE s.amount END), 0) AS settled,
               COALESCE(BOOL_OR(s.amount <> 0), false) AS has_nz
        FROM naijue_erp.sales_settlement s WHERE s.sales_id = h.id
      ) ss ON true
      WHERE h.customer_id = p_party_id AND h.status = 'APPROVED'
        AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
        AND (h.net_due <> 0 OR ss.has_nz)
      UNION ALL
      SELECT (CASE d.doc_kind WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount) WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
        WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
        WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0)) ELSE 0 END)::numeric
      FROM naijue_erp.finance_document d
      WHERE d.status = 'APPROVED' AND d.party_kind = 'CUSTOMER' AND d.party_id = p_party_id AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
    ) SELECT ROUND(COALESCE(SUM(net_delta), 0)::numeric, 2), COUNT(*)::int INTO v_net, v_cnt FROM m;
  ELSE
    WITH m AS (
      SELECT op.net_receivable::numeric AS net_delta FROM naijue_erp.finance_opening_party op WHERE op.party_kind = 'SUPPLIER' AND op.party_id = p_party_id
      UNION ALL
      SELECT (-(b.payable_amount - b.cash_paid_amount))::numeric FROM naijue_erp.finance_purchase_ap_bridge b
      WHERE b.supplier_id = p_party_id AND b.status = 'APPROVED' AND (b.payable_amount <> 0 OR b.cash_paid_amount <> 0)
        AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED')))
      UNION ALL
      SELECT (-(ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END))::numeric
      FROM (
        SELECT ph.id, ph.number, ph.supplier_id, ph.total_amount, b.cash_paid_amount AS bridge_cash,
          ROW_NUMBER() OVER (PARTITION BY ph.number, ph.supplier_id ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC) AS rn
        FROM naijue_erp.purchase_header ph LEFT JOIN naijue_erp.finance_purchase_ap_bridge b ON b.number = ph.number AND b.supplier_id = ph.supplier_id AND b.status = 'APPROVED'
        WHERE ph.supplier_id = p_party_id AND ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
      ) ph WHERE ph.total_amount <> 0 OR (ph.rn = 1 AND COALESCE(ph.bridge_cash, 0) <> 0)
      UNION ALL
      SELECT (CASE d.doc_kind WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount) WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
        WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
        WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0)) ELSE 0 END)::numeric
      FROM naijue_erp.finance_document d
      WHERE d.status = 'APPROVED' AND d.party_kind = 'SUPPLIER' AND d.party_id = p_party_id AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
    ) SELECT ROUND(COALESCE(SUM(net_delta), 0)::numeric, 2), COUNT(*)::int INTO v_net, v_cnt FROM m;
  END IF;
  IF v_cnt = 0 AND v_net = 0 THEN
    DELETE FROM naijue_erp.party_balance_summary WHERE party_kind = p_party_kind AND party_id = p_party_id;
  ELSE
    INSERT INTO naijue_erp.party_balance_summary (party_kind, party_id, net_receivable, tx_count, updated_at)
    VALUES (p_party_kind, p_party_id, v_net, v_cnt, now())
    ON CONFLICT (party_kind, party_id) DO UPDATE SET net_receivable = EXCLUDED.net_receivable, tx_count = EXCLUDED.tx_count, updated_at = EXCLUDED.updated_at;
  END IF;
END; $$;
ALTER FUNCTION naijue_erp.recompute_party_balance_summary(text, uuid) OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.recompute_party_balance_pair(p_kind1 text, p_id1 uuid, p_kind2 text, p_id2 uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
BEGIN
  IF p_id1 IS NULL OR p_kind1 IS NULL THEN PERFORM naijue_erp.recompute_party_balance_summary(p_kind2, p_id2); RETURN; END IF;
  IF p_id2 IS NULL OR p_kind2 IS NULL OR (p_kind1 = p_kind2 AND p_id1 = p_id2) THEN PERFORM naijue_erp.recompute_party_balance_summary(p_kind1, p_id1); RETURN; END IF;
  IF (p_kind1 < p_kind2) OR (p_kind1 = p_kind2 AND p_id1::text <= p_id2::text) THEN
    PERFORM naijue_erp.recompute_party_balance_summary(p_kind1, p_id1); PERFORM naijue_erp.recompute_party_balance_summary(p_kind2, p_id2);
  ELSE
    PERFORM naijue_erp.recompute_party_balance_summary(p_kind2, p_id2); PERFORM naijue_erp.recompute_party_balance_summary(p_kind1, p_id1);
  END IF;
END; $$;
ALTER FUNCTION naijue_erp.recompute_party_balance_pair(text, uuid, text, uuid) OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_party_balance_opening() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN PERFORM naijue_erp.recompute_party_balance_summary(OLD.party_kind, OLD.party_id);
  ELSIF TG_OP = 'INSERT' THEN PERFORM naijue_erp.recompute_party_balance_summary(NEW.party_kind, NEW.party_id);
  ELSE PERFORM naijue_erp.recompute_party_balance_pair(OLD.party_kind, OLD.party_id, NEW.party_kind, NEW.party_id); END IF;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_party_balance_opening() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.is_import_batch_published(p_batch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
  SELECT p_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = p_batch_id AND ib.status = 'IMPORTED');
$$;
ALTER FUNCTION naijue_erp.is_import_batch_published(uuid) OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_party_balance_purchase() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
BEGIN
  IF TG_TABLE_NAME = 'purchase_header' THEN
    IF TG_OP = 'DELETE' THEN IF naijue_erp.is_import_batch_published(OLD.import_batch_id) THEN PERFORM naijue_erp.recompute_party_balance_summary('SUPPLIER', OLD.supplier_id); END IF;
    ELSIF TG_OP = 'INSERT' THEN IF naijue_erp.is_import_batch_published(NEW.import_batch_id) THEN PERFORM naijue_erp.recompute_party_balance_summary('SUPPLIER', NEW.supplier_id); END IF;
    ELSE IF naijue_erp.is_import_batch_published(OLD.import_batch_id) OR naijue_erp.is_import_batch_published(NEW.import_batch_id) THEN PERFORM naijue_erp.recompute_party_balance_pair('SUPPLIER', OLD.supplier_id, 'SUPPLIER', NEW.supplier_id); END IF; END IF;
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN PERFORM naijue_erp.recompute_party_balance_summary('SUPPLIER', OLD.supplier_id);
  ELSIF TG_OP = 'INSERT' THEN PERFORM naijue_erp.recompute_party_balance_summary('SUPPLIER', NEW.supplier_id);
  ELSE PERFORM naijue_erp.recompute_party_balance_pair('SUPPLIER', OLD.supplier_id, 'SUPPLIER', NEW.supplier_id); END IF;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_party_balance_purchase() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_party_balance_sales_header() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN IF OLD.status = 'APPROVED' AND naijue_erp.is_import_batch_published(OLD.import_batch_id) THEN PERFORM naijue_erp.recompute_party_balance_summary('CUSTOMER', OLD.customer_id); END IF;
  ELSIF TG_OP = 'INSERT' THEN IF NEW.status = 'APPROVED' AND naijue_erp.is_import_batch_published(NEW.import_batch_id) THEN PERFORM naijue_erp.recompute_party_balance_summary('CUSTOMER', NEW.customer_id); END IF;
  ELSE IF (OLD.status = 'APPROVED' AND naijue_erp.is_import_batch_published(OLD.import_batch_id)) OR (NEW.status = 'APPROVED' AND naijue_erp.is_import_batch_published(NEW.import_batch_id)) THEN PERFORM naijue_erp.recompute_party_balance_pair('CUSTOMER', OLD.customer_id, 'CUSTOMER', NEW.customer_id); END IF; END IF;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_party_balance_sales_header() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_party_balance_sales_settlement_ins() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE v_cid uuid;
BEGIN
  FOR v_cid IN SELECT DISTINCT sh.customer_id FROM new_rows nr JOIN naijue_erp.sales_header sh ON sh.id = nr.sales_id WHERE sh.status = 'APPROVED' AND naijue_erp.is_import_batch_published(sh.import_batch_id) ORDER BY sh.customer_id LOOP
    PERFORM naijue_erp.recompute_party_balance_summary('CUSTOMER', v_cid);
  END LOOP;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_party_balance_sales_settlement_ins() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_party_balance_sales_settlement_upd() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE v_cid uuid;
BEGIN
  FOR v_cid IN SELECT DISTINCT sh.customer_id FROM (SELECT sales_id FROM old_rows UNION SELECT sales_id FROM new_rows) s JOIN naijue_erp.sales_header sh ON sh.id = s.sales_id WHERE sh.status = 'APPROVED' AND naijue_erp.is_import_batch_published(sh.import_batch_id) ORDER BY sh.customer_id LOOP
    PERFORM naijue_erp.recompute_party_balance_summary('CUSTOMER', v_cid);
  END LOOP;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_party_balance_sales_settlement_upd() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_party_balance_sales_settlement_del() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE v_cid uuid;
BEGIN
  FOR v_cid IN SELECT DISTINCT sh.customer_id FROM old_rows orw JOIN naijue_erp.sales_header sh ON sh.id = orw.sales_id WHERE sh.status = 'APPROVED' AND naijue_erp.is_import_batch_published(sh.import_batch_id) ORDER BY sh.customer_id LOOP
    PERFORM naijue_erp.recompute_party_balance_summary('CUSTOMER', v_cid);
  END LOOP;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_party_balance_sales_settlement_del() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_party_balance_finance_doc() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN IF OLD.status = 'APPROVED' AND OLD.party_kind IS NOT NULL AND OLD.party_id IS NOT NULL THEN PERFORM naijue_erp.recompute_party_balance_summary(OLD.party_kind, OLD.party_id); END IF;
  ELSIF TG_OP = 'INSERT' THEN IF NEW.status = 'APPROVED' AND NEW.party_kind IS NOT NULL AND NEW.party_id IS NOT NULL THEN PERFORM naijue_erp.recompute_party_balance_summary(NEW.party_kind, NEW.party_id); END IF;
  ELSE
    IF (OLD.status = 'APPROVED' AND OLD.party_kind IS NOT NULL AND OLD.party_id IS NOT NULL) AND (NEW.status = 'APPROVED' AND NEW.party_kind IS NOT NULL AND NEW.party_id IS NOT NULL) THEN
      PERFORM naijue_erp.recompute_party_balance_pair(OLD.party_kind, OLD.party_id, NEW.party_kind, NEW.party_id);
    ELSIF OLD.status = 'APPROVED' AND OLD.party_kind IS NOT NULL AND OLD.party_id IS NOT NULL THEN PERFORM naijue_erp.recompute_party_balance_summary(OLD.party_kind, OLD.party_id);
    ELSIF NEW.status = 'APPROVED' AND NEW.party_kind IS NOT NULL AND NEW.party_id IS NOT NULL THEN PERFORM naijue_erp.recompute_party_balance_summary(NEW.party_kind, NEW.party_id); END IF;
  END IF;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_party_balance_finance_doc() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_party_balance_finance_settlement_ins() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE rec record;
BEGIN
  FOR rec IN SELECT DISTINCT d.party_kind, d.party_id FROM new_rows nr JOIN naijue_erp.finance_document d ON d.id = nr.document_id WHERE d.status = 'APPROVED' AND d.doc_kind = 'EXPENSE' AND d.party_kind IS NOT NULL AND d.party_id IS NOT NULL ORDER BY d.party_kind, d.party_id LOOP
    PERFORM naijue_erp.recompute_party_balance_summary(rec.party_kind, rec.party_id);
  END LOOP;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_party_balance_finance_settlement_ins() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_party_balance_finance_settlement_upd() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE rec record;
BEGIN
  FOR rec IN SELECT DISTINCT d.party_kind, d.party_id FROM (SELECT document_id FROM old_rows UNION SELECT document_id FROM new_rows) s JOIN naijue_erp.finance_document d ON d.id = s.document_id WHERE d.status = 'APPROVED' AND d.doc_kind = 'EXPENSE' AND d.party_kind IS NOT NULL AND d.party_id IS NOT NULL ORDER BY d.party_kind, d.party_id LOOP
    PERFORM naijue_erp.recompute_party_balance_summary(rec.party_kind, rec.party_id);
  END LOOP;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_party_balance_finance_settlement_upd() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_party_balance_finance_settlement_del() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE rec record;
BEGIN
  FOR rec IN SELECT DISTINCT d.party_kind, d.party_id FROM old_rows orw JOIN naijue_erp.finance_document d ON d.id = orw.document_id WHERE d.status = 'APPROVED' AND d.doc_kind = 'EXPENSE' AND d.party_kind IS NOT NULL AND d.party_id IS NOT NULL ORDER BY d.party_kind, d.party_id LOOP
    PERFORM naijue_erp.recompute_party_balance_summary(rec.party_kind, rec.party_id);
  END LOOP;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_party_balance_finance_settlement_del() OWNER TO erp35_owner_20261110_r3;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.finance_opening_party'::regclass AND tgname = 'trg_party_balance_on_opening' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_party_balance_on_opening AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.finance_opening_party FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_sync_party_balance_opening();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.finance_purchase_ap_bridge'::regclass AND tgname = 'trg_party_balance_on_purchase_bridge' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_party_balance_on_purchase_bridge AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.finance_purchase_ap_bridge FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_sync_party_balance_purchase();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.purchase_header'::regclass AND tgname = 'trg_party_balance_on_purchase_header' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_party_balance_on_purchase_header AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.purchase_header FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_sync_party_balance_purchase();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.sales_header'::regclass AND tgname = 'trg_party_balance_on_sales_header' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_party_balance_on_sales_header AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.sales_header FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_sync_party_balance_sales_header();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.sales_settlement'::regclass AND tgname = 'trg_party_balance_on_sales_settlement_ins' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_party_balance_on_sales_settlement_ins AFTER INSERT ON naijue_erp.sales_settlement REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.trg_sync_party_balance_sales_settlement_ins();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.sales_settlement'::regclass AND tgname = 'trg_party_balance_on_sales_settlement_upd' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_party_balance_on_sales_settlement_upd AFTER UPDATE ON naijue_erp.sales_settlement REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.trg_sync_party_balance_sales_settlement_upd();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.sales_settlement'::regclass AND tgname = 'trg_party_balance_on_sales_settlement_del' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_party_balance_on_sales_settlement_del AFTER DELETE ON naijue_erp.sales_settlement REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.trg_sync_party_balance_sales_settlement_del();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.finance_document'::regclass AND tgname = 'trg_party_balance_on_finance_doc' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_party_balance_on_finance_doc AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.finance_document FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_sync_party_balance_finance_doc();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.finance_document_settlement'::regclass AND tgname = 'trg_party_balance_on_finance_settlement_ins' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_party_balance_on_finance_settlement_ins AFTER INSERT ON naijue_erp.finance_document_settlement REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.trg_sync_party_balance_finance_settlement_ins();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.finance_document_settlement'::regclass AND tgname = 'trg_party_balance_on_finance_settlement_upd' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_party_balance_on_finance_settlement_upd AFTER UPDATE ON naijue_erp.finance_document_settlement REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.trg_sync_party_balance_finance_settlement_upd();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.finance_document_settlement'::regclass AND tgname = 'trg_party_balance_on_finance_settlement_del' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_party_balance_on_finance_settlement_del AFTER DELETE ON naijue_erp.finance_document_settlement REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.trg_sync_party_balance_finance_settlement_del();
  END IF;
END $$;

DO $$
DECLARE v_party_diffs integer := 0;
BEGIN
  WITH party_movements AS (
    SELECT op.party_kind, op.party_id, op.net_receivable::numeric AS net_delta FROM naijue_erp.finance_opening_party op
    UNION ALL
    SELECT 'SUPPLIER'::text, b.supplier_id, (-(b.payable_amount - b.cash_paid_amount))::numeric FROM naijue_erp.finance_purchase_ap_bridge b
    WHERE b.status = 'APPROVED' AND (b.payable_amount <> 0 OR b.cash_paid_amount <> 0)
      AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED')))
    UNION ALL
    SELECT 'SUPPLIER'::text, ph.supplier_id, (-(ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END))::numeric
    FROM (
      SELECT ph.id, ph.number, ph.supplier_id, ph.total_amount, b.cash_paid_amount AS bridge_cash, ROW_NUMBER() OVER (PARTITION BY ph.number, ph.supplier_id ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC) AS rn
      FROM naijue_erp.purchase_header ph LEFT JOIN naijue_erp.finance_purchase_ap_bridge b ON b.number = ph.number AND b.supplier_id = ph.supplier_id AND b.status = 'APPROVED'
      WHERE ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
    ) ph WHERE ph.total_amount <> 0 OR (ph.rn = 1 AND COALESCE(ph.bridge_cash, 0) <> 0)
    UNION ALL
    SELECT 'CUSTOMER'::text, h.customer_id, (h.net_due - COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0))::numeric
    FROM naijue_erp.sales_header h WHERE h.status = 'APPROVED' AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
      AND (h.net_due <> 0 OR EXISTS (SELECT 1 FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id AND ss.amount <> 0))
    UNION ALL
    SELECT d.party_kind, d.party_id, (CASE d.doc_kind WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount) WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
      WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
      WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0)) ELSE 0 END)::numeric
    FROM naijue_erp.finance_document d WHERE d.status = 'APPROVED' AND d.party_id IS NOT NULL AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
  ), expected AS (
    SELECT party_kind, party_id, ROUND(COALESCE(SUM(net_delta), 0)::numeric, 2) AS net_receivable, COUNT(*)::int AS tx_count
    FROM party_movements GROUP BY party_kind, party_id HAVING COUNT(*) > 0 OR COALESCE(SUM(net_delta), 0) <> 0
  )
  SELECT COUNT(*)::int INTO v_party_diffs FROM expected e FULL OUTER JOIN naijue_erp.party_balance_summary s ON s.party_kind = e.party_kind AND s.party_id = e.party_id
  WHERE COALESCE(e.net_receivable, 0) IS DISTINCT FROM COALESCE(s.net_receivable, 0) OR COALESCE(e.tx_count, 0) IS DISTINCT FROM COALESCE(s.tx_count, 0);

  IF v_party_diffs <> 0 THEN
    DELETE FROM naijue_erp.party_balance_summary;
    INSERT INTO naijue_erp.party_balance_summary (party_kind, party_id, net_receivable, tx_count, updated_at)
    WITH party_movements AS (
      SELECT op.party_kind, op.party_id, op.net_receivable::numeric AS net_delta FROM naijue_erp.finance_opening_party op
      UNION ALL
      SELECT 'SUPPLIER'::text, b.supplier_id, (-(b.payable_amount - b.cash_paid_amount))::numeric FROM naijue_erp.finance_purchase_ap_bridge b
      WHERE b.status = 'APPROVED' AND (b.payable_amount <> 0 OR b.cash_paid_amount <> 0)
        AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED')))
      UNION ALL
      SELECT 'SUPPLIER'::text, ph.supplier_id, (-(ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END))::numeric
      FROM (
        SELECT ph.id, ph.number, ph.supplier_id, ph.total_amount, b.cash_paid_amount AS bridge_cash, ROW_NUMBER() OVER (PARTITION BY ph.number, ph.supplier_id ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC) AS rn
        FROM naijue_erp.purchase_header ph LEFT JOIN naijue_erp.finance_purchase_ap_bridge b ON b.number = ph.number AND b.supplier_id = ph.supplier_id AND b.status = 'APPROVED'
        WHERE ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
      ) ph WHERE ph.total_amount <> 0 OR (ph.rn = 1 AND COALESCE(ph.bridge_cash, 0) <> 0)
      UNION ALL
      SELECT 'CUSTOMER'::text, h.customer_id, (h.net_due - COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0))::numeric
      FROM naijue_erp.sales_header h WHERE h.status = 'APPROVED' AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
        AND (h.net_due <> 0 OR EXISTS (SELECT 1 FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id AND ss.amount <> 0))
      UNION ALL
      SELECT d.party_kind, d.party_id, (CASE d.doc_kind WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount) WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
        WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
        WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0)) ELSE 0 END)::numeric
      FROM naijue_erp.finance_document d WHERE d.status = 'APPROVED' AND d.party_id IS NOT NULL AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
    )
    SELECT party_kind, party_id, ROUND(COALESCE(SUM(net_delta), 0)::numeric, 2), COUNT(*)::int, now() FROM party_movements GROUP BY party_kind, party_id HAVING COUNT(*) > 0 OR COALESCE(SUM(net_delta), 0) <> 0;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'naijue_erp' AND c.relname = 'party_balance_summary' AND c.relrowsecurity) THEN
    ALTER TABLE naijue_erp.party_balance_summary ENABLE ROW LEVEL SECURITY;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = 'naijue_erp.party_balance_summary'::regclass AND polname = 'standard_published_runtime') THEN
    CREATE POLICY standard_published_runtime ON naijue_erp.party_balance_summary FOR SELECT TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready()));
  END IF;
END $$;
GRANT SELECT ON TABLE naijue_erp.party_balance_summary TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.lock_party_balance_summary_for_read() RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
BEGIN
  LOCK TABLE naijue_erp.party_balance_summary IN ROW SHARE MODE;
END; $$;
ALTER FUNCTION naijue_erp.lock_party_balance_summary_for_read() OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.lock_party_balance_summary_for_read() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION naijue_erp.lock_party_balance_summary_for_read() TO erp_unified27_runtime_2393dbc6db9581c2;

CREATE OR REPLACE FUNCTION naijue_erp.lock_customer_credit_on_status_change() RETURNS trigger
  LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE
  v_credit_limit numeric(18,2); v_existing_balance numeric; v_this_settled numeric; v_old_settled numeric; v_this_unpaid numeric; v_projected_debt numeric;
BEGIN
  IF (OLD.status = 'APPROVED' OR NEW.status = 'APPROVED') AND OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('naijue:customer-credit:' || NEW.customer_id::text, 0));
    SELECT c.credit_limit INTO v_credit_limit FROM naijue_erp.customer c WHERE c.id = NEW.customer_id;
    IF v_credit_limit IS NOT NULL THEN
      SELECT COALESCE(SUM(CASE ss.direction WHEN 'RECEIVE' THEN ss.amount ELSE -ss.amount END), 0) INTO v_this_settled FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = NEW.id;
      v_this_unpaid := NEW.net_due - v_this_settled;
      IF (NEW.status = 'APPROVED' AND v_this_unpaid > 0) OR (OLD.status = 'APPROVED' AND NEW.status <> 'APPROVED' AND v_this_unpaid < 0) THEN
        PERFORM naijue_erp.lock_party_balance_summary_for_read();
        v_old_settled := v_this_settled;
        SELECT COALESCE((SELECT pbs.net_receivable FROM naijue_erp.party_balance_summary pbs WHERE pbs.party_kind = 'CUSTOMER' AND pbs.party_id = NEW.customer_id), 0)
          - CASE WHEN OLD.status = 'APPROVED' AND OLD.customer_id = NEW.customer_id THEN (OLD.net_due - v_old_settled) ELSE 0 END
        INTO v_existing_balance;
        v_projected_debt := CASE WHEN NEW.status = 'APPROVED' THEN v_existing_balance + v_this_unpaid ELSE v_existing_balance END;
        IF v_projected_debt > v_credit_limit THEN
          RAISE EXCEPTION 'SALES_CREDIT_LIMIT_EXCEEDED' USING ERRCODE = '23514',
            DETAIL = 'existing=' || trunc((v_existing_balance * 100)::numeric)::text || ',unpaid=' || trunc(((CASE WHEN NEW.status = 'APPROVED' THEN v_this_unpaid ELSE 0 END) * 100)::numeric)::text || ',limit=' || trunc((v_credit_limit * 100)::numeric)::text;
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END; $$;
ALTER FUNCTION naijue_erp.lock_customer_credit_on_status_change() OWNER TO erp35_owner_20261110_r3;

CREATE TABLE IF NOT EXISTS naijue_erp.customer_product_last_deal (
  customer_id uuid NOT NULL,
  product_id uuid NOT NULL,
  deal_price numeric(18,2) NOT NULL,
  business_date date NOT NULL,
  sales_id uuid NOT NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, product_id)
);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace JOIN pg_catalog.pg_roles r ON r.oid = c.relowner WHERE n.nspname = 'naijue_erp' AND c.relname = 'customer_product_last_deal' AND r.rolname <> 'erp35_owner_20261110_r3') THEN
    ALTER TABLE naijue_erp.customer_product_last_deal OWNER TO erp35_owner_20261110_r3;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION naijue_erp.recompute_customer_product_last_deal(p_customer_id uuid, p_product_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE v_price numeric(18,2); v_date date; v_sales_id uuid;
BEGIN
  IF p_customer_id IS NULL OR p_product_id IS NULL THEN RETURN; END IF;
  LOCK TABLE naijue_erp.customer_product_last_deal IN ROW EXCLUSIVE MODE;
  PERFORM pg_advisory_xact_lock(hashtextextended('naijue:last-deal:' || p_customer_id::text || ':' || p_product_id::text, 0));
  SELECT l.deal_price, sh.business_date, sh.id INTO v_price, v_date, v_sales_id
  FROM naijue_erp.sku ls
  JOIN naijue_erp.sales_line l ON l.sku_id = ls.id AND l.is_current = true AND l.is_gift IS NOT TRUE AND l.quantity > 0 AND l.deal_price > 0
  JOIN naijue_erp.sales_header sh ON sh.id = l.sales_id AND sh.customer_id = p_customer_id AND sh.status = 'APPROVED'
    AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))
  WHERE ls.product_id = p_product_id
  ORDER BY sh.business_date DESC, sh.created_at DESC NULLS LAST, l.line_no DESC, sh.id DESC, l.id DESC
  LIMIT 1;
  IF v_sales_id IS NULL THEN
    DELETE FROM naijue_erp.customer_product_last_deal WHERE customer_id = p_customer_id AND product_id = p_product_id;
  ELSE
    INSERT INTO naijue_erp.customer_product_last_deal (customer_id, product_id, deal_price, business_date, sales_id, updated_at)
    VALUES (p_customer_id, p_product_id, v_price, v_date, v_sales_id, now())
    ON CONFLICT (customer_id, product_id) DO UPDATE SET deal_price = EXCLUDED.deal_price, business_date = EXCLUDED.business_date, sales_id = EXCLUDED.sales_id, updated_at = EXCLUDED.updated_at;
  END IF;
END; $$;
ALTER FUNCTION naijue_erp.recompute_customer_product_last_deal(uuid, uuid) OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_last_deal_sales_header() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE v_pid uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'APPROVED' AND naijue_erp.is_import_batch_published(OLD.import_batch_id) THEN
      FOR v_pid IN SELECT DISTINCT product_id FROM naijue_erp.customer_product_last_deal WHERE sales_id = OLD.id UNION SELECT DISTINCT ls.product_id FROM naijue_erp.sales_line l JOIN naijue_erp.sku ls ON ls.id = l.sku_id WHERE l.sales_id = OLD.id LOOP
        PERFORM naijue_erp.recompute_customer_product_last_deal(OLD.customer_id, v_pid);
      END LOOP;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.status = 'APPROVED' AND naijue_erp.is_import_batch_published(NEW.import_batch_id) THEN
      FOR v_pid IN SELECT DISTINCT ls.product_id FROM naijue_erp.sales_line l JOIN naijue_erp.sku ls ON ls.id = l.sku_id WHERE l.sales_id = NEW.id LOOP
        PERFORM naijue_erp.recompute_customer_product_last_deal(NEW.customer_id, v_pid);
      END LOOP;
    END IF;
  ELSE
    IF (OLD.status = 'APPROVED' AND naijue_erp.is_import_batch_published(OLD.import_batch_id)) OR (NEW.status = 'APPROVED' AND naijue_erp.is_import_batch_published(NEW.import_batch_id)) THEN
      FOR v_pid IN SELECT DISTINCT ls.product_id FROM naijue_erp.sales_line l JOIN naijue_erp.sku ls ON ls.id = l.sku_id WHERE l.sales_id = NEW.id ORDER BY ls.product_id LOOP
        IF NEW.customer_id IS NOT DISTINCT FROM OLD.customer_id THEN PERFORM naijue_erp.recompute_customer_product_last_deal(OLD.customer_id, v_pid);
        ELSIF OLD.customer_id::text <= NEW.customer_id::text THEN PERFORM naijue_erp.recompute_customer_product_last_deal(OLD.customer_id, v_pid); PERFORM naijue_erp.recompute_customer_product_last_deal(NEW.customer_id, v_pid);
        ELSE PERFORM naijue_erp.recompute_customer_product_last_deal(NEW.customer_id, v_pid); PERFORM naijue_erp.recompute_customer_product_last_deal(OLD.customer_id, v_pid); END IF;
      END LOOP;
    END IF;
  END IF;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_last_deal_sales_header() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_last_deal_sales_line_ins() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE rec record;
BEGIN
  FOR rec IN SELECT DISTINCT sh.customer_id, ls.product_id FROM new_rows nr JOIN naijue_erp.sales_header sh ON sh.id = nr.sales_id JOIN naijue_erp.sku ls ON ls.id = nr.sku_id WHERE sh.status = 'APPROVED' AND naijue_erp.is_import_batch_published(sh.import_batch_id) ORDER BY sh.customer_id, ls.product_id LOOP
    PERFORM naijue_erp.recompute_customer_product_last_deal(rec.customer_id, rec.product_id);
  END LOOP;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_last_deal_sales_line_ins() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_last_deal_sales_line_upd() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE rec record;
BEGIN
  FOR rec IN SELECT DISTINCT sh.customer_id, ls.product_id FROM (SELECT sales_id, sku_id FROM old_rows UNION SELECT sales_id, sku_id FROM new_rows) r JOIN naijue_erp.sales_header sh ON sh.id = r.sales_id JOIN naijue_erp.sku ls ON ls.id = r.sku_id WHERE sh.status = 'APPROVED' AND naijue_erp.is_import_batch_published(sh.import_batch_id) ORDER BY sh.customer_id, ls.product_id LOOP
    PERFORM naijue_erp.recompute_customer_product_last_deal(rec.customer_id, rec.product_id);
  END LOOP;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_last_deal_sales_line_upd() OWNER TO erp35_owner_20261110_r3;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_last_deal_sales_line_del() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
DECLARE rec record;
BEGIN
  FOR rec IN SELECT DISTINCT sh.customer_id, ls.product_id FROM old_rows orw JOIN naijue_erp.sales_header sh ON sh.id = orw.sales_id JOIN naijue_erp.sku ls ON ls.id = orw.sku_id WHERE sh.status = 'APPROVED' AND naijue_erp.is_import_batch_published(sh.import_batch_id) ORDER BY sh.customer_id, ls.product_id LOOP
    PERFORM naijue_erp.recompute_customer_product_last_deal(rec.customer_id, rec.product_id);
  END LOOP;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_last_deal_sales_line_del() OWNER TO erp35_owner_20261110_r3;

DO $$
DECLARE v_deal_diffs integer := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.sales_header'::regclass AND tgname = 'trg_last_deal_on_sales_header' AND NOT tgisinternal) THEN
    DROP TRIGGER trg_last_deal_on_sales_header ON naijue_erp.sales_header;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.sales_header'::regclass AND tgname = 'trg_z_last_deal_on_sales_header' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_z_last_deal_on_sales_header AFTER INSERT OR UPDATE OR DELETE ON naijue_erp.sales_header FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_sync_last_deal_sales_header();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.sales_line'::regclass AND tgname = 'trg_last_deal_on_sales_line_ins' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_last_deal_on_sales_line_ins AFTER INSERT ON naijue_erp.sales_line REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.trg_sync_last_deal_sales_line_ins();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.sales_line'::regclass AND tgname = 'trg_last_deal_on_sales_line_upd' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_last_deal_on_sales_line_upd AFTER UPDATE ON naijue_erp.sales_line REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.trg_sync_last_deal_sales_line_upd();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.sales_line'::regclass AND tgname = 'trg_last_deal_on_sales_line_del' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_last_deal_on_sales_line_del AFTER DELETE ON naijue_erp.sales_line REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION naijue_erp.trg_sync_last_deal_sales_line_del();
  END IF;

  WITH expected_deals AS (
    SELECT DISTINCT ON (sh.customer_id, ls.product_id) sh.customer_id, ls.product_id, l.deal_price, sh.business_date, sh.id AS sales_id
    FROM naijue_erp.sales_header sh JOIN naijue_erp.sales_line l ON l.sales_id = sh.id AND l.is_current = true JOIN naijue_erp.sku ls ON ls.id = l.sku_id
    WHERE sh.status = 'APPROVED' AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))
      AND l.is_gift IS NOT TRUE AND l.quantity > 0 AND l.deal_price > 0
    ORDER BY sh.customer_id, ls.product_id, sh.business_date DESC, sh.created_at DESC NULLS LAST, l.line_no DESC, sh.id DESC, l.id DESC
  )
  SELECT COUNT(*)::int INTO v_deal_diffs
  FROM expected_deals e FULL OUTER JOIN naijue_erp.customer_product_last_deal s ON s.customer_id = e.customer_id AND s.product_id = e.product_id
  WHERE e.deal_price IS DISTINCT FROM s.deal_price OR e.business_date IS DISTINCT FROM s.business_date OR e.sales_id IS DISTINCT FROM s.sales_id;
  IF v_deal_diffs <> 0 THEN
    DELETE FROM naijue_erp.customer_product_last_deal;
    INSERT INTO naijue_erp.customer_product_last_deal (customer_id, product_id, deal_price, business_date, sales_id, updated_at)
    SELECT DISTINCT ON (sh.customer_id, ls.product_id) sh.customer_id, ls.product_id, l.deal_price, sh.business_date, sh.id, now()
    FROM naijue_erp.sales_header sh JOIN naijue_erp.sales_line l ON l.sales_id = sh.id AND l.is_current = true JOIN naijue_erp.sku ls ON ls.id = l.sku_id
    WHERE sh.status = 'APPROVED' AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))
      AND l.is_gift IS NOT TRUE AND l.quantity > 0 AND l.deal_price > 0
    ORDER BY sh.customer_id, ls.product_id, sh.business_date DESC, sh.created_at DESC NULLS LAST, l.line_no DESC, sh.id DESC, l.id DESC;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION naijue_erp.trg_sync_summaries_on_import_batch_publish() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp' AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status AND (OLD.status = 'IMPORTED' OR NEW.status = 'IMPORTED') THEN
    LOCK TABLE naijue_erp.party_balance_summary IN EXCLUSIVE MODE;
    LOCK TABLE naijue_erp.customer_product_last_deal IN EXCLUSIVE MODE;
    WITH affected_pairs AS (
      SELECT DISTINCT sh.customer_id, ls.product_id FROM naijue_erp.sales_header sh JOIN naijue_erp.sales_line l ON l.sales_id = sh.id JOIN naijue_erp.sku ls ON ls.id = l.sku_id
      WHERE sh.import_batch_id = NEW.id AND sh.status = 'APPROVED'
    ), recomputed AS (
      SELECT DISTINCT ON (sh.customer_id, ls.product_id) sh.customer_id, ls.product_id, l.deal_price, sh.business_date, sh.id AS sales_id
      FROM affected_pairs ap JOIN naijue_erp.sales_header sh ON sh.customer_id = ap.customer_id AND sh.status = 'APPROVED'
        AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))
      JOIN naijue_erp.sales_line l ON l.sales_id = sh.id AND l.is_current = true AND l.is_gift IS NOT TRUE AND l.quantity > 0 AND l.deal_price > 0
      JOIN naijue_erp.sku ls ON ls.id = l.sku_id AND ls.product_id = ap.product_id
      ORDER BY sh.customer_id, ls.product_id, sh.business_date DESC, sh.created_at DESC NULLS LAST, l.line_no DESC, sh.id DESC, l.id DESC
    ), del_stale AS (
      DELETE FROM naijue_erp.customer_product_last_deal cpld USING affected_pairs ap
      WHERE cpld.customer_id = ap.customer_id AND cpld.product_id = ap.product_id AND NOT EXISTS (SELECT 1 FROM recomputed r WHERE r.customer_id = ap.customer_id AND r.product_id = ap.product_id)
    )
    INSERT INTO naijue_erp.customer_product_last_deal (customer_id, product_id, deal_price, business_date, sales_id, updated_at)
    SELECT customer_id, product_id, deal_price, business_date, sales_id, now() FROM recomputed
    ON CONFLICT (customer_id, product_id) DO UPDATE SET deal_price = EXCLUDED.deal_price, business_date = EXCLUDED.business_date, sales_id = EXCLUDED.sales_id, updated_at = EXCLUDED.updated_at;

    WITH affected_parties AS (
      SELECT DISTINCT 'CUSTOMER'::text AS party_kind, sh.customer_id AS party_id FROM naijue_erp.sales_header sh WHERE sh.import_batch_id = NEW.id AND sh.status = 'APPROVED'
      UNION
      SELECT DISTINCT 'SUPPLIER'::text AS party_kind, ph.supplier_id AS party_id FROM naijue_erp.purchase_header ph WHERE ph.import_batch_id = NEW.id
    ), movements AS (
      SELECT op.party_kind, op.party_id, op.net_receivable::numeric AS net_delta FROM affected_parties ap JOIN naijue_erp.finance_opening_party op ON op.party_kind = ap.party_kind AND op.party_id = ap.party_id
      UNION ALL
      SELECT 'SUPPLIER'::text, b.supplier_id, (-(b.payable_amount - b.cash_paid_amount))::numeric FROM affected_parties ap JOIN naijue_erp.finance_purchase_ap_bridge b ON ap.party_kind = 'SUPPLIER' AND b.supplier_id = ap.party_id
      WHERE b.status = 'APPROVED' AND (b.payable_amount <> 0 OR b.cash_paid_amount <> 0)
        AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number = b.number AND ph.supplier_id = b.supplier_id AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED')))
      UNION ALL
      SELECT 'SUPPLIER'::text, ph.supplier_id, (-(ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END))::numeric
      FROM (
        SELECT ph.id, ph.number, ph.supplier_id, ph.total_amount, b.cash_paid_amount AS bridge_cash, ROW_NUMBER() OVER (PARTITION BY ph.number, ph.supplier_id ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC) AS rn
        FROM affected_parties ap JOIN naijue_erp.purchase_header ph ON ap.party_kind = 'SUPPLIER' AND ph.supplier_id = ap.party_id
        LEFT JOIN naijue_erp.finance_purchase_ap_bridge b ON b.number = ph.number AND b.supplier_id = ph.supplier_id AND b.status = 'APPROVED'
        WHERE ph.status = 'APPROVED' AND (ph.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = ph.import_batch_id AND ib.status = 'IMPORTED'))
      ) ph WHERE ph.total_amount <> 0 OR (ph.rn = 1 AND COALESCE(ph.bridge_cash, 0) <> 0)
      UNION ALL
      SELECT 'CUSTOMER'::text, h.customer_id, (h.net_due - COALESCE((SELECT SUM(CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id), 0))::numeric
      FROM affected_parties ap JOIN naijue_erp.sales_header h ON ap.party_kind = 'CUSTOMER' AND h.customer_id = ap.party_id
      WHERE h.status = 'APPROVED' AND (h.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = h.import_batch_id AND ib.status = 'IMPORTED'))
        AND (h.net_due <> 0 OR EXISTS (SELECT 1 FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = h.id AND ss.amount <> 0))
      UNION ALL
      SELECT d.party_kind, d.party_id, (CASE d.doc_kind WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount) WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
        WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
        WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0)) ELSE 0 END)::numeric
      FROM affected_parties ap JOIN naijue_erp.finance_document d ON d.party_kind = ap.party_kind AND d.party_id = ap.party_id
      WHERE d.status = 'APPROVED' AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')
    ), recomputed AS (
      SELECT party_kind, party_id, ROUND(COALESCE(SUM(net_delta), 0)::numeric, 2) AS net_receivable, COUNT(*)::int AS tx_count FROM movements GROUP BY party_kind, party_id HAVING COUNT(*) > 0 OR COALESCE(SUM(net_delta), 0) <> 0
    ), del_stale AS (
      DELETE FROM naijue_erp.party_balance_summary pbs USING affected_parties ap
      WHERE pbs.party_kind = ap.party_kind AND pbs.party_id = ap.party_id AND NOT EXISTS (SELECT 1 FROM recomputed r WHERE r.party_kind = ap.party_kind AND r.party_id = ap.party_id)
    )
    INSERT INTO naijue_erp.party_balance_summary (party_kind, party_id, net_receivable, tx_count, updated_at)
    SELECT party_kind, party_id, net_receivable, tx_count, now() FROM recomputed
    ON CONFLICT (party_kind, party_id) DO UPDATE SET net_receivable = EXCLUDED.net_receivable, tx_count = EXCLUDED.tx_count, updated_at = EXCLUDED.updated_at;
  END IF;
  RETURN NULL;
END; $$;
ALTER FUNCTION naijue_erp.trg_sync_summaries_on_import_batch_publish() OWNER TO erp35_owner_20261110_r3;

DO $$
DECLARE v_diff_count integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'naijue_erp.import_batch'::regclass AND tgname = 'trg_summaries_on_import_batch_publish' AND NOT tgisinternal) THEN
    CREATE TRIGGER trg_summaries_on_import_batch_publish AFTER UPDATE OF status ON naijue_erp.import_batch FOR EACH ROW EXECUTE FUNCTION naijue_erp.trg_sync_summaries_on_import_batch_publish();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'naijue_erp' AND c.relname = 'customer_product_last_deal' AND c.relrowsecurity) THEN
    ALTER TABLE naijue_erp.customer_product_last_deal ENABLE ROW LEVEL SECURITY;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid = 'naijue_erp.customer_product_last_deal'::regclass AND polname = 'standard_published_runtime') THEN
    CREATE POLICY standard_published_runtime ON naijue_erp.customer_product_last_deal FOR SELECT TO erp_unified27_runtime_2393dbc6db9581c2 USING ((SELECT naijue_erp.standard_business_ready()));
  END IF;

  SELECT COUNT(*)::int INTO v_diff_count FROM naijue_erp.customer c
  LEFT JOIN naijue_erp.party_balance_summary pbs ON pbs.party_kind = 'CUSTOMER' AND pbs.party_id = c.id
  WHERE COALESCE(pbs.net_receivable, 0) IS DISTINCT FROM ROUND((
    COALESCE((SELECT SUM(op.net_receivable) FROM naijue_erp.finance_opening_party op WHERE op.party_kind = 'CUSTOMER' AND op.party_id = c.id), 0)
    + COALESCE((SELECT SUM(sh.net_due - COALESCE((SELECT SUM(CASE ss.direction WHEN 'RECEIVE' THEN ss.amount ELSE -ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id = sh.id), 0))
      FROM naijue_erp.sales_header sh WHERE sh.customer_id = c.id AND sh.status = 'APPROVED' AND (sh.import_batch_id IS NULL OR EXISTS (SELECT 1 FROM naijue_erp.import_batch ib WHERE ib.id = sh.import_batch_id AND ib.status = 'IMPORTED'))), 0)
    + COALESCE((SELECT SUM(CASE d.doc_kind WHEN 'PAYMENT' THEN (d.total_amount + d.discount_amount) WHEN 'RECEIPT' THEN -(d.total_amount + d.discount_amount)
        WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP', 'PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END
        WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id = d.id), 0)) ELSE 0 END)
      FROM naijue_erp.finance_document d WHERE d.status = 'APPROVED' AND d.party_kind = 'CUSTOMER' AND d.party_id = c.id AND d.doc_kind IN ('PAYMENT', 'RECEIPT', 'PARTY_ADJUST', 'EXPENSE')), 0)
  )::numeric, 2);

  IF v_diff_count <> 0 THEN
    RAISE EXCEPTION 'PARTY_BALANCE_SUMMARY_CUSTOMER_DRIFT: % customer row(s) differ', v_diff_count USING ERRCODE = '23514';
  END IF;
END $$;
GRANT SELECT ON TABLE naijue_erp.customer_product_last_deal TO erp_unified27_runtime_2393dbc6db9581c2;

COMMIT;
