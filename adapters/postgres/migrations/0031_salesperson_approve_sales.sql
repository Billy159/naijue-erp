-- Idempotent migration: allow pure SALESPERSON accounts to APPROVE SALES documents
-- in their current enabled hall (or cross-hall drafts they created themselves),
-- while keeping SALES UNAPPROVE strictly forbidden for pure SALESPERSON,
-- keeping SALES SAVE/VOID strictly owner-scoped, and enforcing pure-SALESPERSON
-- special-case approval blocks (gift/zero-price, below minimum price including
-- after allocated order discount, and negative stock on both SALES and TRANSFER)
-- directly at the PostgreSQL transaction boundary.

BEGIN ISOLATION LEVEL READ COMMITTED;

CREATE OR REPLACE FUNCTION naijue_erp.assert_unified_current_actor(
  account uuid,
  at_time timestamp with time zone,
  kind text,
  target uuid,
  command text
) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'naijue_erp', 'pg_temp'
    AS $$
DECLARE
  actor record;
  h jsonb;
  target_hall uuid;
  target_from_hall uuid;
  target_to_hall uuid;
  is_pure_salesperson boolean;
  is_salesperson_only boolean;
  has_admin_or_wh boolean;
  has_finance boolean;
  has_salesperson boolean;
BEGIN
  SELECT a.id, s.id AS staff_id, s.role, s.roles, s.hall_id INTO STRICT actor
  FROM naijue_erp.user_account a
  JOIN naijue_erp.staff s ON s.id = a.staff_id
  LEFT JOIN naijue_erp.hall hall ON hall.id = s.hall_id
  WHERE a.id = account
    AND a.login_enabled
    AND s.employment_status = '在职'
    AND (s.hall_id IS NULL OR hall.enabled)
  FOR SHARE OF a, s;

  IF at_time IS NULL OR (command = 'MIGRATE_DOCUMENT' AND at_time IS DISTINCT FROM transaction_timestamp()) THEN
    RAISE EXCEPTION 'current command must carry actual transaction actor/time' USING ERRCODE = '23514';
  END IF;

  has_admin_or_wh := ('ADMIN' = ANY(actor.roles) OR 'WAREHOUSE' = ANY(actor.roles));
  has_finance := ('FINANCE' = ANY(actor.roles));
  has_salesperson := ('SALESPERSON' = ANY(actor.roles));
  is_pure_salesperson := NOT has_admin_or_wh AND has_salesperson;
  is_salesperson_only := NOT has_admin_or_wh AND NOT has_finance AND has_salesperson;

  IF kind = 'SALES' THEN
    SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.sales_header x WHERE id = target;
    target_hall := (h->>'hall_id')::uuid;
    IF NOT has_admin_or_wh THEN
      IF command = 'UNAPPROVE' THEN
        IF NOT has_finance THEN
          RAISE EXCEPTION 'ordinary sales actor role/hall/unapprove scope denied' USING ERRCODE = '42501';
        END IF;
      ELSIF command = 'APPROVE' THEN
        IF NOT has_finance THEN
          IF NOT has_salesperson
             OR actor.hall_id IS NULL
             OR target_hall IS NULL
             OR (target_hall IS DISTINCT FROM actor.hall_id
                 AND h->>'created_by_account_id' IS DISTINCT FROM account::text) THEN
            RAISE EXCEPTION 'ordinary sales actor role/hall/unapprove scope denied' USING ERRCODE = '42501';
          END IF;
          -- Pure SALESPERSON special-case hard blocks at DB boundary:
          -- 1. Gift or zero-price rows
          IF EXISTS (
               SELECT 1 FROM naijue_erp.sales_line l
               WHERE l.sales_id = target AND l.is_current AND (l.is_gift IS TRUE OR l.deal_price <= 0)
             ) THEN
            RAISE EXCEPTION 'salesperson cannot approve gift or zero-price sales document' USING ERRCODE = '42501';
          END IF;
          -- 2. Below minimum price (direct deal price or effective price after allocated order discount).
          -- Fail closed if order_discount > 0 without complete, exact per-line allocated_discount facts.
          IF coalesce((h->>'order_discount')::numeric, 0) > 0
             AND (
               EXISTS (
                 SELECT 1 FROM naijue_erp.sales_line l
                 WHERE l.sales_id = target AND l.is_current AND l.allocated_discount IS NULL
               )
               OR (
                 SELECT coalesce(sum(l.allocated_discount), 0)
                 FROM naijue_erp.sales_line l
                 WHERE l.sales_id = target AND l.is_current
               ) IS DISTINCT FROM (h->>'order_discount')::numeric
             ) THEN
            RAISE EXCEPTION 'salesperson cannot approve sales with unallocated order discount' USING ERRCODE = '42501';
          END IF;
          IF EXISTS (
               SELECT 1
               FROM naijue_erp.sales_line l
               JOIN naijue_erp.sku s ON s.id = l.sku_id
               JOIN naijue_erp.product p ON p.id = s.product_id
               WHERE l.sales_id = target
                 AND l.is_current
                 AND l.is_gift IS NOT TRUE
                 AND l.quantity > 0
                 AND p.minimum_price IS NOT NULL
                 AND (
                   l.deal_price < p.minimum_price
                   OR (l.line_amount - coalesce(l.allocated_discount, 0)) < (p.minimum_price * l.quantity)
                 )
             ) THEN
            RAISE EXCEPTION 'salesperson cannot approve sales below minimum price' USING ERRCODE = '42501';
          END IF;
          -- 3. Post-approval negative stock on any net outbound SKU
          IF EXISTS (
               SELECT 1
               FROM (
                 SELECT l.sku_id
                 FROM naijue_erp.sales_line l
                 WHERE l.sales_id = target AND l.is_current
                 GROUP BY l.sku_id
                 HAVING sum(l.quantity) > 0
               ) d
               LEFT JOIN naijue_erp.inventory_balance ib
                 ON ib.warehouse_id = (h->>'warehouse_id')::uuid AND ib.sku_id = d.sku_id
               WHERE coalesce(ib.quantity, 0) < 0
             ) THEN
            RAISE EXCEPTION 'salesperson cannot approve negative-stock sales document' USING ERRCODE = '42501';
          END IF;
        END IF;
      ELSE
        IF NOT has_salesperson
           OR actor.hall_id IS NULL
           OR target_hall IS NULL
           OR h->>'created_by_account_id' IS DISTINCT FROM account::text THEN
          RAISE EXCEPTION 'ordinary sales actor role/hall/unapprove scope denied' USING ERRCODE = '42501';
        END IF;
      END IF;
    END IF;
  ELSIF kind = 'TRANSFER' THEN
    SELECT to_jsonb(x), f.hall_id, t.hall_id INTO STRICT h, target_from_hall, target_to_hall
    FROM naijue_erp.transfer_header x
    JOIN naijue_erp.warehouse f ON f.id = x.from_warehouse_id
    JOIN naijue_erp.warehouse t ON t.id = x.to_warehouse_id
    WHERE x.id = target;
    IF NOT (has_admin_or_wh OR has_salesperson)
       OR (is_pure_salesperson AND (
            actor.hall_id IS NULL
            OR command = 'UNAPPROVE'
            OR (command = 'APPROVE' AND actor.hall_id IS DISTINCT FROM target_to_hall)
            OR (command <> 'APPROVE' AND (
                 (actor.hall_id IS DISTINCT FROM target_from_hall AND actor.hall_id IS DISTINCT FROM target_to_hall)
                 OR h->>'created_role' IS DISTINCT FROM 'SALESPERSON'
                 OR h->>'created_hall_id' IS DISTINCT FROM actor.hall_id::text
                 OR h->>'created_by_account_id' IS DISTINCT FROM account::text
               ))
          )) THEN
      RAISE EXCEPTION 'ordinary transfer actor scope denied' USING ERRCODE = '42501';
    END IF;
    -- Pure SALESPERSON (strictly SALESPERSON without FINANCE/WAREHOUSE/ADMIN) cannot approve
    -- incoming transfers that leave the source warehouse in negative stock.
    IF command = 'APPROVE' AND is_salesperson_only THEN
      IF EXISTS (
           SELECT 1
           FROM (
             SELECT l.sku_id
             FROM naijue_erp.transfer_line l
             WHERE l.transfer_id = target AND l.is_current
             GROUP BY l.sku_id
             HAVING sum(l.quantity) > 0
           ) d
           LEFT JOIN naijue_erp.inventory_balance ib
             ON ib.warehouse_id = (h->>'from_warehouse_id')::uuid AND ib.sku_id = d.sku_id
           WHERE coalesce(ib.quantity, 0) < 0
         ) THEN
        RAISE EXCEPTION 'salesperson cannot approve negative-stock transfer document' USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSIF kind = 'PURCHASE' THEN
    PERFORM 1 FROM naijue_erp.purchase_header x WHERE x.id = target;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ordinary purchase target not found' USING ERRCODE = '23514';
    END IF;
    IF NOT has_admin_or_wh THEN
      RAISE EXCEPTION 'ordinary purchase actor role denied' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'ordinary document kind required' USING ERRCODE = '23514';
  END IF;

  IF command = 'MIGRATE_DOCUMENT' AND NOT ('ADMIN' = ANY(actor.roles)) THEN
    RAISE EXCEPTION 'document conversion requires current administrator' USING ERRCODE = '42501';
  END IF;
END $$;

ALTER FUNCTION naijue_erp.assert_unified_current_actor(uuid, timestamp with time zone, text, uuid, text) OWNER TO erp35_owner_20261110_r3;
REVOKE ALL ON FUNCTION naijue_erp.assert_unified_current_actor(uuid, timestamp with time zone, text, uuid, text) FROM PUBLIC;
GRANT ALL ON FUNCTION naijue_erp.assert_unified_current_actor(uuid, timestamp with time zone, text, uuid, text) TO erp_unified27_runtime_2393dbc6db9581c2;

COMMIT;
