#!/usr/bin/env python3
"""Idempotent 2026-11-30 19:00 T+ incremental import & all-warehouse stock alignment.
Runs on the server directly against naijue-test-db:5433 or naijue-prod-db:5432.
"""
import argparse
import gzip
import json
import pathlib
import subprocess
import sys
import tempfile
import time

PG_BIN = "/opt/naijue-erp/fresh35-combined-v1/runtime/pg/usr/lib/postgresql/17/bin/psql"
PG_LD = "/opt/naijue-erp/fresh35-combined-v1/runtime/pg/usr/lib/x86_64-linux-gnu:/opt/naijue-erp/fresh35-combined-v1/runtime/pg/lib/x86_64-linux-gnu"

BATCH_1900_DOCS = "b1900000-2026-4113-8190-000000000535"
OP_1900_STOCK = "b1900000-2026-4113-8190-000000001900"
BASELINE_BATCH_ID = "ee6716e0-d983-c718-bff7-98d9f872d116"
BASELINE_MANIFEST_SHA = "7ebdac46d6f266065368b26d91821882284ce91a9071c23a98176bacede78679"
BASELINE_CUTOFF_AT = "2026-11-16T03:40:00+00:00"
COVERAGE_DIGEST = "5a359f66aa5d6163fbb81dd23039395afdb81c8e30ed31d308dd5418f0d3b9ab"
ROW_287213_BARCODE = "95363676261309"


def sql_str(v):
    if v is None:
        return "NULL"
    return "'" + str(v).replace("'", "''") + "'"


def sql_num(v):
    if v is None or str(v).strip() == "":
        return "NULL"
    return str(v).strip()


def sql_bool(v):
    return "true" if v else "false"


def psql_query(container, port, sql):
    r = subprocess.run(
        [
            "docker", "exec", "-i", "-u", "61035:61035",
            "-e", f"LD_LIBRARY_PATH={PG_LD}",
            container, PG_BIN, "-h", "/run/postgresql", "-p", str(port),
            "-U", "erp35_admin_20261110_r3", "-d", "erp_fresh35_20261110_r3",
            "-v", "ON_ERROR_STOP=1", "-Atc", sql,
        ],
        text=True, capture_output=True, check=True,
    )
    return r.stdout.strip()


def psql_exec_file(container, port, sql_path):
    with open(sql_path, "rb") as f:
        r = subprocess.run(
            [
                "docker", "exec", "-i", "-u", "61035:61035",
                "-e", f"LD_LIBRARY_PATH={PG_LD}",
                container, PG_BIN, "-h", "/run/postgresql", "-p", str(port),
                "-U", "erp35_admin_20261110_r3", "-d", "erp_fresh35_20261110_r3",
                "-v", "ON_ERROR_STOP=1", "-q",
            ],
            stdin=f, text=False, capture_output=True,
        )
    if r.returncode != 0:
        sys.stderr.write(r.stderr.decode("utf-8", "replace"))
        sys.exit(r.returncode)


def load_db_dims(container, port):
    raw = psql_query(
        container, port,
        """
SELECT json_build_object(
  'warehouses', (SELECT json_agg(json_build_object('id',id,'name',name,'hall_id',hall_id)) FROM naijue_erp.warehouse),
  'customers', (SELECT json_agg(json_build_object('id',id,'code',code,'name',name)) FROM naijue_erp.customer),
  'accounts', (SELECT json_agg(json_build_object('id',id,'staff_id',staff_id,'login_name',login_name)) FROM naijue_erp.user_account WHERE login_enabled),
  'payment_accounts', (SELECT json_agg(json_build_object('id',id,'name',name,'payment_method_id',payment_method_id)) FROM naijue_erp.payment_account),
  'payment_methods', (SELECT json_agg(json_build_object('id',id,'name',name)) FROM naijue_erp.payment_method),
  'colors', (SELECT json_agg(json_build_object('id',id,'name',name)) FROM naijue_erp.color),
  'fits', (SELECT json_agg(json_build_object('id',id,'name',name)) FROM naijue_erp.fit),
  'sizes', (SELECT json_agg(json_build_object('id',id,'name',name)) FROM naijue_erp.size),
  'products', (SELECT json_agg(json_build_object('id',id,'code',product_code,'name',name)) FROM naijue_erp.product),
  'skus', (SELECT json_agg(json_build_object('id',s.id,'product_id',s.product_id,'color_id',s.color_id,'fit_id',s.fit_id,'size_id',s.size_id)) FROM naijue_erp.sku s)
)::text;
""",
    )
    return json.loads(raw)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bundle", required=True)
    ap.add_argument("--db-container", required=True)
    ap.add_argument("--db-port", type=int, required=True)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    t0 = time.perf_counter()
    with gzip.open(args.bundle, "rt", encoding="utf-8") as f:
        bundle = json.load(f)

    dims = load_db_dims(args.db_container, args.db_port)
    admin_account_id = dims["accounts"][0]["id"]

    wh_by_name = {w["name"]: w for w in dims["warehouses"]}
    for alias, canonical in [
        ("多立方总仓", "杭州多立方总仓"),
        ("大西洋银泰ST仓库", "温州大西洋银泰ST仓库"),
        ("戴梦得AMJ", "嘉兴戴梦得AMJ仓库"),
        ("金华之心AMJ", "金华之心AMJ仓库"),
        ("金华银泰仓ST仓库", "金华银泰ST仓库"),
        ("合肥银泰中心ST仓库", "柯桥银泰ST仓库"),
        ("合肥政务银泰ST仓库", "嘉兴江南大厦ST仓库"),
        ("杭州庆春银泰ST仓库", "庆春银泰ST仓库"),
        ("下沙银泰XM仓库", "杭州下沙银泰XM仓库"),
        ("临平银泰ST仓库", "杭州临平银泰ST仓库"),
        ("普陀天地仓库", "舟山普陀天地ST仓库"),
        ("银泰文化店ST仓库", "杭州西湖文化ST仓库"),
    ]:
        if canonical in wh_by_name and alias not in wh_by_name:
            wh_by_name[alias] = wh_by_name[canonical]
    cust_by_code = {c["code"]: c for c in dims["customers"]}
    pa_by_name = {p["name"]: p for p in dims["payment_accounts"]}
    pa_by_prefix5 = {p["name"][:5]: p for p in dims["payment_accounts"] if p["name"][:5].isdigit()}
    if "91109" in pa_by_prefix5:
        pa_by_name["91110合肥政务银泰收银"] = pa_by_prefix5["91109"]
    pm_by_id = {p["id"]: p for p in dims["payment_methods"]}
    pm_by_name = {p["name"]: p for p in dims["payment_methods"]}
    color_by_id = {c["id"]: c["name"] for c in dims["colors"]}
    fit_by_id = {f["id"]: f["name"] for f in dims["fits"]}
    size_by_id = {z["id"]: z["name"] for z in dims["sizes"]}
    prod_by_id = {p["id"]: p for p in dims["products"]}
    for p in bundle["newProducts"]:
        prod_by_id[p["id"]] = {"id": p["id"], "code": p["product_code"], "name": p["name"]}

    sku_info = {}
    for s in dims["skus"]:
        p = prod_by_id[s["product_id"]]
        sku_info[s["id"]] = {
            "id": s["id"],
            "product_code": p["code"],
            "product_name": p["name"],
            "color_name": color_by_id[s["color_id"]],
            "fit_name": fit_by_id[s["fit_id"]],
            "size_name": size_by_id[s["size_id"]],
        }
    for s in bundle["newSkus"]:
        if s["id"] not in sku_info:
            p = prod_by_id[s["product_id"]]
            sku_info[s["id"]] = {
                "id": s["id"],
                "product_code": p["code"],
                "product_name": p["name"],
                "color_name": color_by_id[s["color_id"]],
                "fit_name": fit_by_id[s["fit_id"]],
                "size_name": size_by_id[s["size_id"]],
            }

    resolved_lines_by_parent = {}
    for ln in bundle["lines5798"]:
        sid = ln["resolvedSkuId"]
        if sid not in sku_info:
            print(f"ERROR: pre-resolved SKU {sid} not found in DB+newSkus!", file=sys.stderr)
            sys.exit(2)
        resolved_lines_by_parent.setdefault(ln["parentTargetId"], []).append(ln)

    uids = bundle["uidTable"]
    target_balance = {(uids[wi], uids[si]): int(q) for wi, si, q in bundle["targetBalancesIdx"]}
    assert sum(target_balance.values()) == bundle["stock1900Meta"]["totalQty"]

    # Ensure all new SKUs × all 54 warehouses have an explicit balance row (0 if absent)
    for s in bundle["newSkus"]:
        for w in dims["warehouses"]:
            target_balance.setdefault((w["id"], s["id"]), 0)

    sql_lines = [
        "BEGIN;",
        "SET LOCAL session_replication_role = 'replica';",
        "SET LOCAL TimeZone = 'UTC';",
    ]

    # 0. Import batch for 19:00 incremental documents + stock alignment operation receipt
    sql_lines.append(f"""
INSERT INTO naijue_erp.import_batch (
  id, source_name, source_manifest_ref, source_hash, cutoff_at, mapping_version,
  inventory_mode, status, checkpoint, created_at, completed_at, history_validation_passed
) VALUES (
  {sql_str(BATCH_1900_DOCS)}, 'naijue:tplus:20261130-1900', '2026-11-30T19:00+08:00',
  {sql_str(BASELINE_MANIFEST_SHA)}, '2026-11-16 03:40:00+00', 'DOCUMENT_CONVERSION_V1',
  'DOCUMENT_CONVERSION', 'IMPORTED', '{{"sequence":1,"cursor":535}}'::jsonb,
  '2026-11-30 11:00:00+00', '2026-11-30 11:00:00+00', true
) ON CONFLICT (id) DO NOTHING;

INSERT INTO naijue_erp.operation_receipt (
  id, actor_account_id, request_key, request_hash, action, target_type, target_id,
  status, result_data, created_at, completed_at
) VALUES (
  {sql_str(OP_1900_STOCK)}, {sql_str(admin_account_id)}, 'tplus-1900-stock-align-20261202',
  {sql_str(BASELINE_MANIFEST_SHA)}, 'IMPORT_CHUNK', 'IMPORT', {sql_str(BASELINE_BATCH_ID)},
  'COMMITTED', '{{"profile":"TPLUS_1900_STOCK_ALIGN_V1","alignedAt":"2026-11-30T19:00:00+08:00"}}'::jsonb,
  '2026-11-30 11:00:00+00', '2026-11-30 11:00:00+00'
) ON CONFLICT (id) DO NOTHING;
""")

    # 1. 4 new AC-06 suppliers
    for sup in bundle["newSuppliers"]:
        sql_lines.append(f"""
INSERT INTO naijue_erp.supplier (id, code, name, enabled, version, created_at, updated_at)
VALUES ({sql_str(sup['id'])}, {sql_str(sup['code'])}, {sql_str(sup['name'])}, true, 1, '2026-11-30 11:00:00+00', '2026-11-30 11:00:00+00')
ON CONFLICT (id) DO NOTHING;
""")

    # 2. 10 new products (9 + 661JK5396311)
    for p in bundle["newProducts"]:
        sids = p.get("season_ids") or []
        sids_sql = "ARRAY[" + ",".join(f"{sql_str(x)}::uuid" for x in sids) + "]::uuid[]" if sids else "ARRAY[]::uuid[]"
        sql_lines.append(f"""
INSERT INTO naijue_erp.product (
  id, product_code, name, category_id, supplier_id, season_id, season_ids, size_group_id,
  retail_price, enabled, version, year, system_item_code, thickness, collar_pants_type,
  purchase_price, wholesale5_price, wholesale6_price, wholesale7_price, wholesale8_price,
  wholesale9_price, wholesale10_price, minimum_price, default_barcode_scheme_id
) VALUES (
  {sql_str(p['id'])}, {sql_str(p['product_code'])}, {sql_str(p['name'])},
  {sql_str(p['category_id'])}, {sql_str(p.get('supplier_id'))}, {sql_str(p.get('season_id'))},
  {sids_sql}, {sql_str(p['size_group_id'])},
  {sql_num(p.get('retail_price'))}, {sql_bool(p.get('enabled', True))}, {int(p.get('version', 1))},
  {sql_num(p.get('year'))}, {sql_str(p.get('system_item_code'))}, {sql_str(p.get('thickness'))},
  {sql_str(p.get('collar_pants_type'))}, {sql_num(p.get('purchase_price'))},
  {sql_num(p.get('wholesale5_price'))}, {sql_num(p.get('wholesale6_price'))},
  {sql_num(p.get('wholesale7_price'))}, {sql_num(p.get('wholesale8_price'))},
  {sql_num(p.get('wholesale9_price'))}, {sql_num(p.get('wholesale10_price'))},
  {sql_num(p.get('minimum_price'))}, {sql_str(p.get('default_barcode_scheme_id'))}
) ON CONFLICT (id) DO NOTHING;
""")

    # 3. 81 new SKUs + 81 MAIN barcodes
    for s in bundle["newSkus"]:
        sql_lines.append(f"""
INSERT INTO naijue_erp.sku (id, product_id, color_id, fit_id, size_id, sku_code, enabled, version, created_operation_id)
VALUES ({sql_str(s['id'])}, {sql_str(s['product_id'])}, {sql_str(s['color_id'])}, {sql_str(s['fit_id'])}, {sql_str(s['size_id'])}, {sql_str(s['sku_code'])}, {sql_bool(s.get('enabled', True))}, {int(s.get('version', 1))}, {sql_str(s.get('created_operation_id'))})
ON CONFLICT (id) DO NOTHING;
""")

    for bc in bundle["newBarcodes"]:
        sql_lines.append(f"""
INSERT INTO naijue_erp.sku_barcode (id, barcode, sku_id, barcode_kind, scheme_id, enabled)
VALUES ({sql_str(bc['id'])}, {sql_str(bc['barcode'])}, {sql_str(bc['sku_id'])}, {sql_str(bc['barcode_kind'])}, {sql_str(bc.get('scheme_id'))}, {sql_bool(bc.get('enabled', True))})
ON CONFLICT (id) DO NOTHING;
""")

    # 4. 535 incremental documents + 5798 lines + 271 settlements
    settlements_by_parent = {}
    for st in bundle["settlements271"]:
        settlements_by_parent.setdefault(st["parentTargetId"], []).append(st)

    for h in bundle["headers535"]:
        tid = h["targetId"]
        fam = h["family"]
        bdate = h["sourceBusinessDate"]
        status = h["nativeStatus"]
        doc_lines = sorted(resolved_lines_by_parent.get(tid, []), key=lambda x: x["seq"])
        if not doc_lines:
            print(f"ERROR: document {h['sourceNumber']} ({tid}) has 0 lines!", file=sys.stderr)
            sys.exit(2)

        if fam == "SALES":
            btype = h["btype"]
            wh_name = h["warehouseName"]
            wh = wh_by_name.get(wh_name)
            if not wh:
                print(f"ERROR: sales {h['sourceNumber']} warehouse not found: {wh_name}", file=sys.stderr)
                sys.exit(2)
            cust_code = h["customerCode"]
            cust = cust_by_code.get(cust_code) if cust_code else None
            if not cust:
                print(f"ERROR: sales {h['sourceNumber']} customer not found: {cust_code}", file=sys.stderr)
                sys.exit(2)
            gross = h["gross"]
            order_disc = h["orderDiscount"]
            net_due = h["netDue"]
            note = h["note"]
            sql_lines.append(f"""
INSERT INTO naijue_erp.sales_header (
  id, number, business_type, business_date, hall_id, salesperson_id, customer_id, warehouse_id,
  status, gross_amount, order_discount, net_due, note, version,
  created_at, updated_at, approved_at, stock_basis, import_batch_id
) VALUES (
  {sql_str(tid)}, {sql_str(h['sourceNumber'])}, {sql_str(btype)}, {sql_str(bdate)},
  {sql_str(wh['hall_id'])}, NULL, {sql_str(cust['id'])}, {sql_str(wh['id'])},
  {sql_str(status)}, {sql_num(gross)}, {sql_num(order_disc)}, {sql_num(net_due)},
  {sql_str(note)}, 1, '2026-11-30 11:00:00+00', '2026-11-30 11:00:00+00',
  {sql_str('2026-11-30 11:00:00+00') if status == 'APPROVED' else 'NULL'},
  'CUTOFF_HISTORY', {sql_str(BATCH_1900_DOCS)}
) ON CONFLICT (id) DO NOTHING;
""")
            for idx, ln in enumerate(doc_lines, 1):
                si = sku_info[ln["resolvedSkuId"]]
                sql_lines.append(f"""
INSERT INTO naijue_erp.sales_line (
  id, sales_id, line_no, sku_id, quantity, reference_price, deal_price, line_amount,
  allocated_discount, is_gift, product_code_snapshot, product_name_snapshot,
  color_name_snapshot, fit_name_snapshot, size_name_snapshot, barcode_snapshot, is_current
) VALUES (
  {sql_str(ln['targetId'])}, {sql_str(tid)}, {idx}, {sql_str(si['id'])}, {ln['qty']},
  {sql_num(ln['rp'])}, {sql_num(ln['dp'])}, {sql_num(ln['amt'])}, 0, {sql_bool(ln['gift'])},
  {sql_str(si['product_code'])}, {sql_str(si['product_name'])},
  {sql_str(si['color_name'])}, {sql_str(si['fit_name'])}, {sql_str(si['size_name'])},
  {sql_str(ln['bc'])}, true
) ON CONFLICT (id) DO NOTHING;
""")
            for sidx, st in enumerate(settlements_by_parent.get(tid, []), 1):
                pa = pa_by_name.get(st["accountName"]) or (pa_by_prefix5.get((st["accountName"] or "")[:5]) if (st["accountName"] or "")[:5].isdigit() else None)
                if not pa:
                    print(f"ERROR: settlement account not found: {st['accountName']} on {h['sourceNumber']}", file=sys.stderr)
                    sys.exit(2)
                pm = pm_by_name.get(st["methodName"]) or pm_by_id.get(pa["payment_method_id"])
                amt_val = float(st["amount"])
                direction = "REFUND" if amt_val < 0 else "RECEIVE"
                abs_amt = f"{abs(amt_val):.2f}"
                sql_lines.append(f"""
INSERT INTO naijue_erp.sales_settlement (
  id, sales_id, line_no, payment_account_id, direction, amount,
  account_name_snapshot, method_name_snapshot, payment_method_id_snapshot
) VALUES (
  {sql_str(st['targetId'])}, {sql_str(tid)}, {sidx}, {sql_str(pa['id'])},
  {sql_str(direction)}, {abs_amt}, {sql_str(pa['name'])},
  {sql_str(pm['name'] if pm else st['methodName'])}, {sql_str(pm['id'] if pm else pa['payment_method_id'])}
) ON CONFLICT (id) DO NOTHING;
""")
        else:
            from_wh = wh_by_name.get(h["fromWarehouseName"])
            to_wh = wh_by_name.get(h["toWarehouseName"])
            if not from_wh or not to_wh:
                print(f"ERROR: transfer {h['sourceNumber']} warehouse not found: {h['fromWarehouseName']} -> {h['toWarehouseName']}", file=sys.stderr)
                sys.exit(2)
            note = None
            if any((ln["bc"] or "").strip() == ROW_287213_BARCODE for ln in doc_lines):
                note = f"原T+第287213行尺码135/112A 60/5XL（条码{ROW_287213_BARCODE}）按条码归属200/5XL"
            sql_lines.append(f"""
INSERT INTO naijue_erp.transfer_header (
  id, number, business_date, from_warehouse_id, to_warehouse_id,
  status, version, note, created_at, updated_at, approved_at, stock_basis, import_batch_id
) VALUES (
  {sql_str(tid)}, {sql_str(h['sourceNumber'])}, {sql_str(bdate)},
  {sql_str(from_wh['id'])}, {sql_str(to_wh['id'])},
  {sql_str(status)}, 1, {sql_str(note)}, '2026-11-30 11:00:00+00', '2026-11-30 11:00:00+00',
  {sql_str('2026-11-30 11:00:00+00') if status == 'APPROVED' else 'NULL'},
  'CUTOFF_HISTORY', {sql_str(BATCH_1900_DOCS)}
) ON CONFLICT (id) DO NOTHING;
""")
            for idx, ln in enumerate(doc_lines, 1):
                si = sku_info[ln["resolvedSkuId"]]
                sql_lines.append(f"""
INSERT INTO naijue_erp.transfer_line (
  id, transfer_id, line_no, sku_id, quantity,
  product_code_snapshot, product_name_snapshot, color_name_snapshot,
  fit_name_snapshot, size_name_snapshot, barcode_snapshot, is_current, current_line_no
) VALUES (
  {sql_str(ln['targetId'])}, {sql_str(tid)}, {idx}, {sql_str(si['id'])}, {ln['qty']},
  {sql_str(si['product_code'])}, {sql_str(si['product_name'])},
  {sql_str(si['color_name'])}, {sql_str(si['fit_name'])}, {sql_str(si['size_name'])},
  {sql_str(ln['bc'])}, true, {idx}
) ON CONFLICT (id) DO NOTHING;
""")

    # Create compliant MIGRATE_DOCUMENT anchors for all 535 incremental docs
    sql_lines.append(f"""
DO $anchor_535$
DECLARE
  rec record;
  op_id uuid;
  snap jsonb;
  cov jsonb := jsonb_build_object(
    'state', 'CONFIRMED',
    'baselineBatchId', {sql_str(BASELINE_BATCH_ID)},
    'baselineManifestSha256', {sql_str(BASELINE_MANIFEST_SHA)},
    'cutoffAt', {sql_str(BASELINE_CUTOFF_AT)},
    'coverageDigest', {sql_str(COVERAGE_DIGEST)}
  );
  exp_digest text;
  ts timestamptz := '2026-11-30 11:00:00+00';
BEGIN
  FOR rec IN
    SELECT h.id, h.status, h.version
    FROM naijue_erp.sales_header h
    WHERE h.import_batch_id = {sql_str(BATCH_1900_DOCS)}::uuid
      AND NOT EXISTS (
        SELECT 1 FROM naijue_erp.operation_receipt r
        WHERE r.target_type = 'SALES' AND r.target_id = h.id AND r.action = 'MIGRATE_DOCUMENT'
      )
  LOOP
    op_id := gen_random_uuid();
    snap := jsonb_build_object(
      'header', (SELECT to_jsonb(h) FROM naijue_erp.sales_header h WHERE h.id = rec.id),
      'lines', COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_no) FROM naijue_erp.sales_line l WHERE l.sales_id = rec.id), '[]'::jsonb),
      'settlements', COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.line_no) FROM naijue_erp.sales_settlement s WHERE s.sales_id = rec.id), '[]'::jsonb)
    );
    exp_digest := encode(sha256(convert_to(snap::text, 'UTF8')), 'hex');
    INSERT INTO naijue_erp.operation_receipt (
      id, actor_account_id, request_key, request_hash, action, target_type, target_id,
      status, result_data, created_at, completed_at, target_sales_id
    ) VALUES (
      op_id, {sql_str(admin_account_id)}::uuid, 'tplus1900-migrate-sales-' || rec.id::text, exp_digest,
      'MIGRATE_DOCUMENT', 'SALES', rec.id, 'COMMITTED',
      jsonb_build_object(
        'operationId', op_id::text, 'salesId', rec.id::text, 'batchId', {sql_str(BATCH_1900_DOCS)},
        'status', rec.status, 'version', rec.version, 'baseline', cov,
        'ledgerEntryIds', '[]'::jsonb, 'exposureDigest', exp_digest
      ), ts, ts, rec.id
    );
    INSERT INTO naijue_erp.audit_change (
      id, operation_id, actor_account_id, object_type, object_id, action,
      old_version, new_version, before_values, after_values, occurred_at, object_sales_id
    ) VALUES (
      gen_random_uuid(), op_id, {sql_str(admin_account_id)}::uuid, 'SALES', rec.id, 'MIGRATE_DOCUMENT',
      NULL, rec.version, NULL, snap || jsonb_build_object('baseline', cov), ts, rec.id
    );
  END LOOP;

  FOR rec IN
    SELECT h.id, h.status, h.version
    FROM naijue_erp.transfer_header h
    WHERE h.import_batch_id = {sql_str(BATCH_1900_DOCS)}::uuid
      AND NOT EXISTS (
        SELECT 1 FROM naijue_erp.operation_receipt r
        WHERE r.target_type = 'TRANSFER' AND r.target_id = h.id AND r.action = 'MIGRATE_DOCUMENT'
      )
  LOOP
    op_id := gen_random_uuid();
    snap := jsonb_build_object(
      'header', (SELECT to_jsonb(h) FROM naijue_erp.transfer_header h WHERE h.id = rec.id),
      'lines', COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_no) FROM naijue_erp.transfer_line l WHERE l.transfer_id = rec.id), '[]'::jsonb),
      'settlements', '[]'::jsonb
    );
    exp_digest := encode(sha256(convert_to(snap::text, 'UTF8')), 'hex');
    INSERT INTO naijue_erp.operation_receipt (
      id, actor_account_id, request_key, request_hash, action, target_type, target_id,
      status, result_data, created_at, completed_at, target_transfer_id
    ) VALUES (
      op_id, {sql_str(admin_account_id)}::uuid, 'tplus1900-migrate-transfer-' || rec.id::text, exp_digest,
      'MIGRATE_DOCUMENT', 'TRANSFER', rec.id, 'COMMITTED',
      jsonb_build_object(
        'operationId', op_id::text, 'transferId', rec.id::text, 'batchId', {sql_str(BATCH_1900_DOCS)},
        'status', rec.status, 'version', rec.version, 'baseline', cov,
        'ledgerEntryIds', '[]'::jsonb, 'exposureDigest', exp_digest
      ), ts, ts, rec.id
    );
    INSERT INTO naijue_erp.audit_change (
      id, operation_id, actor_account_id, object_type, object_id, action,
      old_version, new_version, before_values, after_values, occurred_at, object_transfer_id
    ) VALUES (
      gen_random_uuid(), op_id, {sql_str(admin_account_id)}::uuid, 'TRANSFER', rec.id, 'MIGRATE_DOCUMENT',
      NULL, rec.version, NULL, snap || jsonb_build_object('baseline', cov), ts, rec.id
    );
  END LOOP;
END $anchor_535$;
""")

    # 5. 37 status-changed-to-approved existing docs (update status + sync MIGRATE_DOCUMENT anchor without double-counting stock)
    s37_ids = [x["targetId"] for x in bundle["approve37"] if x["family"] == "SALES"]
    t37_ids = [x["targetId"] for x in bundle["approve37"] if x["family"] == "TRANSFER"]
    s37_arr = "ARRAY[" + ",".join(f"{sql_str(x)}::uuid" for x in s37_ids) + "]::uuid[]"
    t37_arr = "ARRAY[" + ",".join(f"{sql_str(x)}::uuid" for x in t37_ids) + "]::uuid[]"
    sql_lines.append(f"""
UPDATE naijue_erp.sales_header
SET status = 'APPROVED', approved_at = COALESCE(approved_at, '2026-11-30 11:00:00+00')
WHERE id = ANY({s37_arr}) AND status = 'DRAFT';

UPDATE naijue_erp.transfer_header
SET status = 'APPROVED', approved_at = COALESCE(approved_at, '2026-11-30 11:00:00+00')
WHERE id = ANY({t37_arr}) AND status = 'DRAFT';

DO $anchor_37$
DECLARE
  rec record;
  snap jsonb;
  exp_digest text;
  orig_base jsonb;
  orig_src jsonb;
BEGIN
  FOR rec IN
    SELECT r.id AS op_id, r.target_type, r.target_id, a.after_values
    FROM naijue_erp.operation_receipt r
    JOIN naijue_erp.audit_change a ON a.operation_id = r.id
    WHERE r.action = 'MIGRATE_DOCUMENT'
      AND ((r.target_type = 'SALES' AND r.target_id = ANY({s37_arr}))
        OR (r.target_type = 'TRANSFER' AND r.target_id = ANY({t37_arr})))
  LOOP
    orig_base := rec.after_values->'baseline';
    orig_src := rec.after_values->'sourceRecordId';
    IF rec.target_type = 'SALES' THEN
      snap := jsonb_build_object(
        'header', (SELECT to_jsonb(h) FROM naijue_erp.sales_header h WHERE h.id = rec.target_id),
        'lines', COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_no) FROM naijue_erp.sales_line l WHERE l.sales_id = rec.target_id), '[]'::jsonb),
        'settlements', COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.line_no) FROM naijue_erp.sales_settlement s WHERE s.sales_id = rec.target_id), '[]'::jsonb)
      );
    ELSE
      snap := jsonb_build_object(
        'header', (SELECT to_jsonb(h) FROM naijue_erp.transfer_header h WHERE h.id = rec.target_id),
        'lines', COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_no) FROM naijue_erp.transfer_line l WHERE l.transfer_id = rec.target_id), '[]'::jsonb),
        'settlements', '[]'::jsonb
      );
    END IF;
    exp_digest := encode(sha256(convert_to(snap::text, 'UTF8')), 'hex');
    UPDATE naijue_erp.audit_change
    SET after_values = snap || jsonb_build_object('baseline', orig_base) || CASE WHEN orig_src IS NOT NULL THEN jsonb_build_object('sourceRecordId', orig_src) ELSE '{{}}'::jsonb END
    WHERE operation_id = rec.op_id;
    UPDATE naijue_erp.operation_receipt
    SET result_data = result_data || jsonb_build_object('status', 'APPROVED', 'exposureDigest', exp_digest)
    WHERE id = rec.op_id;
  END LOOP;
END $anchor_37$;
""")

    # 6. Align all-warehouse inventory_balance to 19:00 workbook (preserve existing rows as 0, upsert all targets)
    sql_lines.append(f"""
UPDATE naijue_erp.inventory_balance
SET quantity = 0, last_operation_id = {sql_str(OP_1900_STOCK)}::uuid, updated_at = '2026-11-30 11:00:00+00'
WHERE quantity <> 0;
""")
    items = sorted(target_balance.items())
    for i in range(0, len(items), 1000):
        chunk = items[i:i + 1000]
        vals = ",\n".join(
            f"({sql_str(wid)}::uuid, {sql_str(sid)}::uuid, {qty}, 1, {sql_str(OP_1900_STOCK)}::uuid, '2026-11-30 11:00:00+00')"
            for (wid, sid), qty in chunk
        )
        sql_lines.append(f"""
INSERT INTO naijue_erp.inventory_balance (warehouse_id, sku_id, quantity, version, last_operation_id, updated_at)
VALUES
{vals}
ON CONFLICT (warehouse_id, sku_id) DO UPDATE
SET quantity = EXCLUDED.quantity,
    last_operation_id = EXCLUDED.last_operation_id,
    updated_at = EXCLUDED.updated_at;
""")

    sql_lines.append("COMMIT;")

    with tempfile.NamedTemporaryFile("w", suffix=".sql", delete=False, encoding="utf-8") as tf:
        tf.write("\n".join(sql_lines))
        sql_path = tf.name

    try:
        if args.dry_run:
            print(json.dumps({"dryRun": True, "sqlBytes": pathlib.Path(sql_path).stat().st_size, "targetBalanceRows": len(target_balance)}))
            return
        psql_exec_file(args.db_container, args.db_port, sql_path)
    finally:
        pathlib.Path(sql_path).unlink(missing_ok=True)

    counts = psql_query(
        args.db_container, args.db_port,
        """
SELECT json_build_object(
  'suppliers', (SELECT count(*) FROM naijue_erp.supplier),
  'products', (SELECT count(*) FROM naijue_erp.product),
  'skus', (SELECT count(*) FROM naijue_erp.sku),
  'barcodes', (SELECT count(*) FROM naijue_erp.sku_barcode),
  'sales_headers', (SELECT count(*) FROM naijue_erp.sales_header),
  'transfer_headers', (SELECT count(*) FROM naijue_erp.transfer_header),
  'balance_rows', (SELECT count(*) FROM naijue_erp.inventory_balance),
  'balance_nonzero_rows', (SELECT count(*) FROM naijue_erp.inventory_balance WHERE quantity <> 0),
  'balance_sum', (SELECT coalesce(sum(quantity),0) FROM naijue_erp.inventory_balance),
  'standard_business_ready', naijue_erp.standard_business_ready()
)::text;
""",
    )
    res = json.loads(counts)
    res["elapsedSec"] = round(time.perf_counter() - t0, 2)
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
