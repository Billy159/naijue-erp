-- Idempotent migration: allow FINANCE accounts (pure FINANCE or multi-role with FINANCE)
-- to APPROVE and UNAPPROVE SALES documents across all halls, while keeping SALES SAVE/VOID
-- restricted to ADMIN/WAREHOUSE or own-draft SALESPERSON, and leaving TRANSFER/PURCHASE unchanged.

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

  IF kind = 'SALES' THEN
    SELECT to_jsonb(x) INTO STRICT h FROM naijue_erp.sales_header x WHERE id = target;
    target_hall := (h->>'hall_id')::uuid;
    IF NOT has_admin_or_wh THEN
      IF command IN ('APPROVE', 'UNAPPROVE') THEN
        IF NOT has_finance THEN
          RAISE EXCEPTION 'ordinary sales actor role/hall/unapprove scope denied' USING ERRCODE = '42501';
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
