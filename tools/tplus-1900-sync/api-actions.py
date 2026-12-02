#!/usr/bin/env python3
"""Closed-loop HTTP API rehearsal (test) and formal post-open actions (prod).
Runs on the server against localhost gateway or public origin using a short-lived
admin session that is ALWAYS deleted in finally.
"""
import argparse
import hashlib
import json
import secrets
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid

PG_BIN = "/opt/naijue-erp/fresh35-combined-v1/runtime/pg/usr/lib/postgresql/17/bin/psql"
PG_LD = "/opt/naijue-erp/fresh35-combined-v1/runtime/pg/usr/lib/x86_64-linux-gnu:/opt/naijue-erp/fresh35-combined-v1/runtime/pg/lib/x86_64-linux-gnu"

SA_0039_ID = "e62c5c64-9235-7db7-443c-c9b9738b2965"
PROD_510XF_ID = "581db25f-b14b-e8ec-8077-6e64a1a2926e"
SCHEME_510XF_ID = "0e70e45e-1a51-4d44-afe8-0002cf3fb7ef"
FIVE_MAIN_BARCODES = [
    {"skuId": "43ce6b59-fd31-373c-030b-50191f985c33", "barcode": "565395661504202", "schemeId": SCHEME_510XF_ID},
    {"skuId": "31cc83a1-d8d9-4534-a5fe-926dc0143a43", "barcode": "565395661504203", "schemeId": SCHEME_510XF_ID},
    {"skuId": "8d60079d-33a8-5e8d-3948-99bf416f51cb", "barcode": "565395661504204", "schemeId": SCHEME_510XF_ID},
    {"skuId": "cee0f679-ff0d-54bf-4e3a-5f2a58a22578", "barcode": "565395661504205", "schemeId": SCHEME_510XF_ID},
    {"skuId": "c5e11c42-cba9-9c90-adac-0b971dadf434", "barcode": "565395661504206", "schemeId": SCHEME_510XF_ID},
]


def psql(container, port, sql):
    r = subprocess.run(
        [
            "docker", "exec", "-u", "61035:61035",
            "-e", f"LD_LIBRARY_PATH={PG_LD}",
            container, PG_BIN, "-h", "/run/postgresql", "-p", str(port),
            "-U", "erp35_admin_20261110_r3", "-d", "erp_fresh35_20261110_r3",
            "-v", "ON_ERROR_STOP=1", "-Atc", sql,
        ],
        text=True, capture_output=True, check=True,
    )
    return r.stdout.strip()


class ApiClient:
    def __init__(self, base_url, origin, cookie, insecure=False):
        self.base_url = base_url.rstrip("/")
        self.origin = origin.rstrip("/")
        self.cookie = cookie
        self.ctx = ssl._create_unverified_context() if insecure else ssl.create_default_context()

    def post(self, path, payload, extra_headers=None):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {
            "Content-Type": "application/json",
            "Origin": self.origin,
            "Cookie": f"__Host-naijue_session={self.cookie}",
        }
        if extra_headers:
            headers.update(extra_headers)
        req = urllib.request.Request(self.base_url + path, data=data, headers=headers, method="POST")
        t0 = time.perf_counter()
        try:
            with urllib.request.urlopen(req, context=self.ctx, timeout=60) as resp:
                raw = resp.read()
                ms = round((time.perf_counter() - t0) * 1000, 1)
                return resp.status, json.loads(raw.decode("utf-8")), len(raw), ms
        except urllib.error.HTTPError as e:
            raw = e.read()
            ms = round((time.perf_counter() - t0) * 1000, 1)
            try:
                body = json.loads(raw.decode("utf-8"))
            except Exception:
                body = {"raw": raw.decode("utf-8", "replace")[:400]}
            return e.code, body, len(raw), ms


def create_temp_session(container, port):
    row = psql(
        container, port,
        "SELECT u.id || '|' || u.auth_version FROM naijue_erp.user_account u "
        "JOIN naijue_erp.staff s ON s.id = u.staff_id "
        "WHERE s.role = 'ADMIN' AND u.login_enabled AND s.employment_status = '在职' "
        "ORDER BY u.created_at LIMIT 1;",
    )
    admin_id, auth_ver = row.split("|")
    token = secrets.token_urlsafe(32)
    thash = hashlib.sha256(("naijue-erp:session:v1:" + token).encode("utf-8")).hexdigest()
    psql(
        container, port,
        f"INSERT INTO naijue_erp.auth_session (token_hash, account_id, auth_version, created_at, expires_at) "
        f"VALUES ('{thash}', '{admin_id}', {int(auth_ver)}, now(), now() + interval '1 hour');",
    )
    return thash, token


def delete_temp_session(container, port, thash):
    try:
        psql(container, port, f"DELETE FROM naijue_erp.auth_session WHERE token_hash = '{thash}';")
    except Exception:
        pass


def benchmark_inventory(client, runs=5):
    times = []
    last_bytes = 0
    summary = {}
    for _ in range(runs):
        st, body, nbytes, ms = client.post("/api/inventory/query", {
            "filter": {"products": [], "categories": [], "warehouses": [], "suppliers": [], "fits": [], "seasons": []},
            "page": 1, "pageSize": 100,
        })
        assert st == 200, f"inventory/query failed: {st} {body}"
        times.append(ms)
        last_bytes = nbytes
        groups = body.get("groups") or []
        summary = {
            "exactTotalProducts": body.get("exactTotalProducts"),
            "allMatchesTotal": body.get("allMatchesTotal"),
            "groupsReturned": len(groups),
            "warehouseLabels": len(body.get("warehouseLabels") or []),
            "firstProductRows": len(groups[0].get("rows") or []) if groups else 0,
        }
    return {"timesMs": times, "bytes": last_bytes, **summary}


def restore_aborted_rehearsal_transfers(client, container, port, run_tag):
    rows = psql(
        container, port,
        """
SELECT h.id || '|' || h.version
FROM naijue_erp.transfer_header h
WHERE h.status = 'DRAFT' AND h.stock_basis = 'CUTOFF_HISTORY' AND h.version >= 2
  AND h.import_batch_id <> 'b1900000-2026-4113-8190-000000000535'::uuid;
""",
    )
    restored = []
    for line in rows.splitlines():
        if not line.strip():
            continue
        tid, ver = line.split("|")
        st, body, _, _ = client.post("/api/transfers/commands", {
            "action": "APPROVE",
            "requestKey": f"restore-hist-tr-{run_tag}-{tid[:8]}",
            "expectedVersion": int(ver),
            "transferId": tid,
        })
        assert st == 200, f"Failed to restore aborted transfer {tid}: {st} {body}"
        restored.append({"transferId": tid, "version": body["version"]})
    return restored


def test_historical_transfer_unapprove(client, container, port, run_tag):
    # Pick 1 existing baseline APPROVED transfer with 1-3 lines where both warehouses and all SKU/master rows are enabled
    row = psql(
        container, port,
        """
SELECT h.id || '|' || h.from_warehouse_id || '|' || h.to_warehouse_id || '|' || (SELECT l.sku_id FROM naijue_erp.transfer_line l WHERE l.transfer_id = h.id ORDER BY l.line_no LIMIT 1)
FROM naijue_erp.transfer_header h
JOIN naijue_erp.warehouse fw ON fw.id = h.from_warehouse_id AND fw.enabled
JOIN naijue_erp.warehouse tw ON tw.id = h.to_warehouse_id AND tw.enabled
JOIN naijue_erp.operation_receipt r ON r.target_type = 'TRANSFER' AND r.target_id = h.id AND r.action = 'MIGRATE_DOCUMENT'
WHERE h.status = 'APPROVED' AND h.stock_basis = 'CUTOFF_HISTORY' AND h.version = 1
  AND h.import_batch_id <> 'b1900000-2026-4113-8190-000000000535'::uuid
  AND (SELECT count(*) FROM naijue_erp.transfer_line l WHERE l.transfer_id = h.id) BETWEEN 1 AND 3
  AND NOT EXISTS (
    SELECT 1 FROM naijue_erp.transfer_line l
    JOIN naijue_erp.sku s ON s.id = l.sku_id
    JOIN naijue_erp.product p ON p.id = s.product_id
    WHERE l.transfer_id = h.id
      AND (NOT s.enabled OR NOT p.enabled)
  )
ORDER BY h.business_date DESC, h.id LIMIT 1;
""",
    )
    assert row, "No historical approved transfer found!"
    tid, from_wh, to_wh, sku_id = row.split("|")
    st1, b1, _, ms1 = client.post("/api/transfers/commands", {
        "action": "UNAPPROVE",
        "requestKey": f"hist-tr-unapprove-{run_tag}-{tid[:8]}",
        "expectedVersion": 1,
        "transferId": tid,
    })
    assert st1 == 200, f"Historical transfer UNAPPROVE failed: {st1} {b1}"

    ledger_unapprove_endpoints = []
    ledger_types = set()
    st2 = None
    b2 = None
    ms2 = None
    try:
        # Read ledger on BOTH endpoints (from_wh & to_wh) to verify 调拨弃审（退回）/（扣回）
        for wh_id, expected_ep in ((from_wh, "FROM"), (to_wh, "TO")):
            st_l, b_l, _, _ = client.post(
                "/api/inventory/ledger/query",
                {
                    "warehouseId": wh_id, "skuId": sku_id, "pageSize": 20, "after": None, "page": 1,
                    "filter": {"dateFrom": None, "dateTo": None, "businessType": None, "source": ""},
                },
                extra_headers={"X-Naijue-Ledger-Transition": "recorded-v1"},
            )
            assert st_l == 200, f"inventory/ledger/query failed: {st_l} {b_l}"
            matched = None
            for it in (b_l.get("entries") or []):
                disp = it.get("display") or {}
                lbl = disp.get("businessType") or it.get("eventKind")
                if lbl:
                    ledger_types.add(lbl)
                src = it.get("source") or {}
                if it.get("eventKind") == "UNAPPROVE" and src.get("kind") == "TRANSFER" and src.get("transferId") == tid and src.get("endpoint") == expected_ep:
                    matched = {
                        "endpoint": expected_ep,
                        "label": "调拨弃审（退回）" if expected_ep == "FROM" else "调拨弃审（扣回）",
                        "quantityDelta": it.get("quantityDelta"),
                        "baselineAnchorOperationId": it.get("baselineAnchorOperationId"),
                        "balanceTransition": disp.get("balanceTransition"),
                    }
            assert matched and matched["baselineAnchorOperationId"], f"Missing UNAPPROVE {expected_ep} ledger entry with baselineAnchorOperationId: {b_l}"
            ledger_unapprove_endpoints.append(matched)
    finally:
        # Re-APPROVE ALWAYS to keep exact stock intact!
        st2, b2, _, ms2 = client.post("/api/transfers/commands", {
            "action": "APPROVE",
            "requestKey": f"hist-tr-reapprove-{run_tag}-{tid[:8]}",
            "expectedVersion": b1["version"],
            "transferId": tid,
        })
    assert st2 == 200, f"Historical transfer re-APPROVE failed: {st2} {b2}"
    return {
        "transferId": tid,
        "unapproveStatus": st1, "unapproveVersion": b1["version"], "unapproveMs": ms1,
        "ledgerBusinessTypes": sorted(ledger_types),
        "ledgerUnapproveEndpoints": ledger_unapprove_endpoints,
        "reapproveStatus": st2, "reapproveVersion": b2["version"], "reapproveMs": ms2,
    }


def fix_cash_sa0039(client, container, port, run_tag):
    # Read SA-2026-10-0039 current state from DB for exact draft fields
    raw = psql(
        container, port,
        f"""
SELECT json_build_object(
  'header', (SELECT row_to_json(h) FROM naijue_erp.sales_header h WHERE h.id = '{SA_0039_ID}'),
  'lines', (SELECT json_agg(row_to_json(l) ORDER BY l.line_no) FROM naijue_erp.sales_line l WHERE l.sales_id = '{SA_0039_ID}' AND l.is_current),
  'settlements', (SELECT json_agg(row_to_json(s) ORDER BY s.line_no) FROM naijue_erp.sales_settlement s WHERE s.sales_id = '{SA_0039_ID}')
)::text;
""",
    )
    doc = json.loads(raw)
    h = doc["header"]
    lines = doc["lines"]
    setts = doc["settlements"]
    orig_ver = int(h["version"])

    # If already corrected to net_due (2614.00) and APPROVED, return idempotently
    if h["status"] == "APPROVED" and len(setts) == 1 and abs(float(setts[0]["amount"]) - float(h["net_due"])) < 0.005:
        return {"alreadyCorrected": True, "salesId": SA_0039_ID, "version": orig_ver, "amount": f"{float(setts[0]['amount']):.2f}"}

    # Step 1: UNAPPROVE SA-2026-10-0039
    if h["status"] == "APPROVED":
        st_u, b_u, _, _ = client.post("/api/sales/commands", {
            "action": "UNAPPROVE",
            "requestKey": f"sa0039-unapprove-{run_tag}",
            "expectedVersion": orig_ver,
            "salesId": SA_0039_ID,
        })
        assert st_u == 200, f"SA-0039 UNAPPROVE failed: {st_u} {b_u}"
        cur_ver = b_u["version"]
    else:
        cur_ver = orig_ver

    def to_minor(v):
        if v is None:
            return None
        return str(int(round(float(v) * 100)))

    # Try Path A: SAVE settlement amount = 261400 on SA-2026-10-0039 -> APPROVE
    draft_a = {
        "header": {
            "id": h["id"],
            "number": h["number"],
            "businessType": h["business_type"],
            "businessDate": str(h["business_date"])[:10],
            "hallId": h["hall_id"],
            "customerId": h["customer_id"],
            "salespersonId": h["salesperson_id"],
            "warehouseId": h["warehouse_id"],
            "grossAmount": to_minor(h["gross_amount"]),
            "orderDiscount": to_minor(h["order_discount"]),
            "netDue": to_minor(h["net_due"]),
            "note": h["note"],
        },
        "lines": [
            {
                "id": l["id"],
                "salesId": l["sales_id"],
                "lineNo": l["line_no"],
                "skuId": l["sku_id"],
                "quantity": str(int(l["quantity"])),
                "referencePrice": to_minor(l["reference_price"]),
                "dealPrice": to_minor(l["deal_price"]),
                "pricingRule": l["pricing_rule"],
                "discountTenths": l["discount_tenths"],
                "zeroConfirmed": l["zero_confirmed"],
                "lineAmount": to_minor(l["line_amount"]),
                "allocatedDiscount": to_minor(l["allocated_discount"]),
                "isGift": l["is_gift"],
                "snapshot": {
                    "productCode": l["product_code_snapshot"],
                    "productName": l["product_name_snapshot"],
                    "colorName": l["color_name_snapshot"],
                    "fitName": l["fit_name_snapshot"],
                    "sizeName": l["size_name_snapshot"],
                    "barcode": l["barcode_snapshot"],
                },
                "isCurrent": True,
            }
            for l in lines
        ],
        "settlements": [
            {
                "id": s["id"],
                "salesId": s["sales_id"],
                "lineNo": s["line_no"],
                "paymentAccountId": s["payment_account_id"],
                "paymentMethodId": s["payment_method_id_snapshot"],
                "direction": s["direction"],
                "amount": to_minor(h["net_due"]),  # 261400
            }
            for s in setts
        ],
    }

    st_s, b_s, _, _ = client.post("/api/sales/commands", {
        "action": "SAVE",
        "requestKey": f"sa0039-save-2614-{run_tag}",
        "expectedVersion": cur_ver,
        "draft": draft_a,
    })
    if st_s == 200:
        st_a, b_a, _, _ = client.post("/api/sales/commands", {
            "action": "APPROVE",
            "requestKey": f"sa0039-approve-2614-{run_tag}",
            "expectedVersion": b_s["version"],
            "salesId": SA_0039_ID,
        })
        assert st_a == 200, f"Path A APPROVE failed: {st_a} {b_a}"
        rb = psql(container, port, f"SELECT status || '|' || version || '|' || (SELECT amount FROM naijue_erp.sales_settlement WHERE sales_id = '{SA_0039_ID}' LIMIT 1) FROM naijue_erp.sales_header WHERE id = '{SA_0039_ID}';")
        return {"path": "A_DIRECT_CORRECTION", "salesId": SA_0039_ID, "saveStatus": st_s, "approveStatus": st_a, "readback": rb}

    # Path B (冲红重开): VOID SA-2026-10-0039 -> prepare-create + SAVE + APPROVE replacement with 2614.00
    st_v, b_v, _, _ = client.post("/api/sales/commands", {
        "action": "VOID",
        "requestKey": f"sa0039-void-{run_tag}",
        "expectedVersion": cur_ver,
        "salesId": SA_0039_ID,
    })
    assert st_v == 200, f"Path A SAVE failed ({st_s} {b_s}) and Path B VOID failed ({st_v} {b_v})"

    # Prepare new replacement sale via /api/sales/prepare-create (yuan strings + current paymentAccount.payment_method_id)
    def to_yuan(v):
        return f"{float(v):.2f}"

    pa_cur_pm = psql(container, port, f"SELECT payment_method_id FROM naijue_erp.payment_account WHERE id = '{setts[0]['payment_account_id']}';")
    sp_id = h["salesperson_id"] or psql(container, port, "SELECT id FROM naijue_erp.staff WHERE employment_status = '在职' LIMIT 1;")

    prop = {
        "businessType": h["business_type"],
        "businessDate": str(h["business_date"])[:10],
        "hallId": h["hall_id"],
        "warehouseId": h["warehouse_id"],
        "customerId": h["customer_id"],
        "salespersonId": sp_id,
        "orderDiscount": to_yuan(h["order_discount"]),
        "note": f"冲红重开原单 {h['number']}（原实收 2950.00 修正为 2614.00）",
        "lines": [
            {
                "skuId": l["sku_id"],
                "quantity": str(int(l["quantity"])),
                "dealPrice": to_yuan(l["deal_price"]),
                "pricingRule": "UNIT_PRICE",
                "discountTenths": None,
                "zeroConfirmed": float(l["deal_price"]) == 0,
                "isGift": bool(l["is_gift"]),
            }
            for l in lines
        ],
        "settlements": [
            {
                "paymentAccountId": setts[0]["payment_account_id"],
                "paymentMethodId": pa_cur_pm,
                "direction": "RECEIVE",
                "amount": to_yuan(h["net_due"]),
            }
        ],
    }
    st_p, b_p, _, _ = client.post("/api/sales/prepare-create", prop)
    assert st_p == 200, f"Path B prepare-create failed: {st_p} {b_p} (Path A was {st_s} {b_s})"
    st_ns, b_ns, _, _ = client.post("/api/sales/commands", {
        "action": "SAVE",
        "requestKey": f"sa0039-reopen-save-{run_tag}",
        "expectedVersion": None,
        "draft": b_p,
    })
    assert st_ns == 200, f"Path B SAVE failed: {st_ns} {b_ns}"
    new_id = b_ns["salesId"]
    st_na, b_na, _, _ = client.post("/api/sales/commands", {
        "action": "APPROVE",
        "requestKey": f"sa0039-reopen-approve-{run_tag}",
        "expectedVersion": b_ns["version"],
        "salesId": new_id,
    })
    assert st_na == 200, f"Path B APPROVE failed: {st_na} {b_na}"
    rb = psql(container, port, f"SELECT number || '|' || status || '|' || version || '|' || (SELECT amount FROM naijue_erp.sales_settlement WHERE sales_id = '{new_id}' LIMIT 1) FROM naijue_erp.sales_header WHERE id = '{new_id}';")
    return {
        "path": "B_VOID_AND_REOPEN", "pathAReject": {"status": st_s, "body": b_s},
        "voidedSalesId": SA_0039_ID, "reopenedSalesId": new_id, "readback": rb,
    }


def enable_five_main_barcodes(client, container, port, run_tag):
    ver = int(psql(container, port, f"SELECT version FROM naijue_erp.product WHERE id = '{PROD_510XF_ID}';"))
    existing = psql(
        container, port,
        "SELECT count(*) FROM naijue_erp.sku_barcode WHERE barcode IN ('565395661504202','565395661504203','565395661504204','565395661504205','565395661504206') AND barcode_kind = 'MAIN' AND enabled;",
    )
    if int(existing) == 5:
        return {"alreadyEnabled": True, "productId": PROD_510XF_ID, "version": ver, "enabledCount": 5}
    st, body, _, ms = client.post("/api/products/v2/commands", {
        "action": "EDIT",
        "requestKey": f"enable-5-main-510XF5395661-{run_tag}",
        "id": PROD_510XF_ID,
        "expectedVersion": ver,
        "mainBarcodeAdditions": FIVE_MAIN_BARCODES,
    })
    assert st == 200, f"5 MAIN barcodes EDIT failed: {st} {body}"
    rb = psql(
        container, port,
        "SELECT count(*) FROM naijue_erp.sku_barcode WHERE barcode IN ('565395661504202','565395661504203','565395661504204','565395661504205','565395661504206') AND barcode_kind = 'MAIN' AND enabled;",
    )
    assert int(rb) == 5, f"Expected 5 enabled MAIN barcodes, got {rb}"
    return {"status": st, "ms": ms, "productId": PROD_510XF_ID, "newVersion": body["version"], "enabledCount": int(rb)}


def read_master_counts(container, port):
    raw = psql(
        container, port,
        """
SELECT json_build_object(
  'suppliers', (SELECT count(*) FROM naijue_erp.supplier),
  'products', (SELECT count(*) FROM naijue_erp.product),
  'skus', (SELECT count(*) FROM naijue_erp.sku),
  'barcodes', (SELECT count(*) FROM naijue_erp.sku_barcode),
  'seasons', (SELECT count(*) FROM naijue_erp.season),
  'sizeGroups', (SELECT count(*) FROM naijue_erp.size_group)
)::text;
""",
    )
    return json.loads(raw)


def test_ordinary_docs_lifecycle(client, container, port, run_tag):
    # Pick:
    # - Transfer: new product 661JK5396311 SKU with MAIN barcode & >=1 stock from its warehouse -> another enabled warehouse
    # - Sale: an enabled store warehouse whose enabled hall has an enabled payment_account (via payment_account_hall) & enabled payment_method, plus an enabled SKU with MAIN barcode & >=1 stock
    meta = json.loads(psql(
        container, port,
        """
SELECT json_build_object(
  'tr', (
    SELECT json_build_object('from_wh', w.id, 'sku', s.id)
    FROM naijue_erp.inventory_balance b
    JOIN naijue_erp.warehouse w ON w.id = b.warehouse_id AND w.enabled
    JOIN naijue_erp.sku s ON s.id = b.sku_id AND s.enabled
    JOIN naijue_erp.product p ON p.id = s.product_id AND p.enabled AND p.product_code = '661JK5396311'
    WHERE b.quantity >= 1
      AND EXISTS (SELECT 1 FROM naijue_erp.sku_barcode sb WHERE sb.sku_id = s.id AND sb.barcode_kind = 'MAIN' AND sb.enabled)
    ORDER BY b.quantity DESC LIMIT 1
  ),
  'sa', (
    SELECT json_build_object('wh', w.id, 'hall_id', w.hall_id, 'pa_id', pa.id, 'pm_id', pa.payment_method_id, 'sku', s.id)
    FROM naijue_erp.inventory_balance b
    JOIN naijue_erp.warehouse w ON w.id = b.warehouse_id AND w.enabled
    JOIN naijue_erp.hall h ON h.id = w.hall_id AND h.enabled
    JOIN naijue_erp.payment_account_hall pah ON pah.hall_id = h.id
    JOIN naijue_erp.payment_account pa ON pa.id = pah.payment_account_id AND pa.enabled
    JOIN naijue_erp.payment_method pm ON pm.id = pa.payment_method_id AND pm.enabled
    JOIN naijue_erp.sku s ON s.id = b.sku_id AND s.enabled
    JOIN naijue_erp.product p ON p.id = s.product_id AND p.enabled
    WHERE b.quantity >= 1
      AND EXISTS (SELECT 1 FROM naijue_erp.sku_barcode sb WHERE sb.sku_id = s.id AND sb.barcode_kind = 'MAIN' AND sb.enabled)
    ORDER BY b.quantity DESC LIMIT 1
  ),
  'cust', (SELECT id FROM naijue_erp.customer WHERE enabled LIMIT 1),
  'sp', (SELECT id FROM naijue_erp.staff WHERE employment_status = '在职' LIMIT 1)
)::text;
""",
    ))
    assert meta["tr"] and meta["sa"] and meta["cust"] and meta["sp"], f"Missing ordinary lifecycle fixtures: {meta}"
    to_wh = meta["sa"]["wh"]
    if to_wh == meta["tr"]["from_wh"]:
        to_wh = psql(container, port, f"SELECT id FROM naijue_erp.warehouse WHERE enabled AND id <> '{meta['tr']['from_wh']}' LIMIT 1;")
    # 1. Ordinary Transfer: prepare-create -> SAVE -> APPROVE -> UNAPPROVE -> VOID
    st_tp, b_tp, _, _ = client.post("/api/transfers/prepare-create", {
        "businessDate": "2026-12-02",
        "note": f"rehearsal-transfer-{run_tag}",
        "fromWarehouseId": meta["tr"]["from_wh"],
        "toWarehouseId": to_wh,
        "lines": [{"skuId": meta["tr"]["sku"], "quantity": "1"}],
    })
    assert st_tp == 200, f"transfer prepare-create failed: {st_tp} {b_tp}"
    st_ts, b_ts, _, _ = client.post("/api/transfers/commands", {
        "action": "SAVE", "requestKey": f"ord-tr-save-{run_tag}", "expectedVersion": None, "draft": b_tp,
    })
    assert st_ts == 200, f"transfer SAVE failed: {st_ts} {b_ts}"
    tid = b_ts["transferId"]
    st_ta, b_ta, _, _ = client.post("/api/transfers/commands", {
        "action": "APPROVE", "requestKey": f"ord-tr-app-{run_tag}", "expectedVersion": b_ts["version"], "transferId": tid,
    })
    assert st_ta == 200, f"transfer APPROVE failed: {st_ta} {b_ta}"
    st_tu, b_tu, _, _ = client.post("/api/transfers/commands", {
        "action": "UNAPPROVE", "requestKey": f"ord-tr-unapp-{run_tag}", "expectedVersion": b_ta["version"], "transferId": tid,
    })
    assert st_tu == 200, f"transfer UNAPPROVE failed: {st_tu} {b_tu}"
    st_tv, b_tv, _, _ = client.post("/api/transfers/commands", {
        "action": "VOID", "requestKey": f"ord-tr-void-{run_tag}", "expectedVersion": b_tu["version"], "transferId": tid,
    })
    assert st_tv == 200, f"transfer VOID failed: {st_tv} {b_tv}"

    # 2. Ordinary Sale: prepare-create -> SAVE -> APPROVE -> UNAPPROVE -> VOID
    st_sp, b_sp, _, _ = client.post("/api/sales/prepare-create", {
        "businessType": "SALE",
        "businessDate": "2026-12-02",
        "hallId": meta["sa"]["hall_id"],
        "warehouseId": meta["sa"]["wh"],
        "customerId": meta["cust"],
        "salespersonId": meta["sp"],
        "orderDiscount": "0.00",
        "note": f"rehearsal-sale-{run_tag}",
        "lines": [{
            "skuId": meta["sa"]["sku"], "quantity": "1", "dealPrice": "100.00",
            "pricingRule": "UNIT_PRICE", "discountTenths": None, "zeroConfirmed": False, "isGift": False,
        }],
        "settlements": [{
            "paymentAccountId": meta["sa"]["pa_id"],
            "paymentMethodId": meta["sa"]["pm_id"],
            "direction": "RECEIVE",
            "amount": "100.00",
        }],
    })
    assert st_sp == 200, f"sale prepare-create failed: {st_sp} {b_sp}"
    st_ss, b_ss, _, _ = client.post("/api/sales/commands", {
        "action": "SAVE", "requestKey": f"ord-sa-save-{run_tag}", "expectedVersion": None, "draft": b_sp,
    })
    assert st_ss == 200, f"sale SAVE failed: {st_ss} {b_ss}"
    sid = b_ss["salesId"]
    st_sa, b_sa, _, _ = client.post("/api/sales/commands", {
        "action": "APPROVE", "requestKey": f"ord-sa-app-{run_tag}", "expectedVersion": b_ss["version"], "salesId": sid,
    })
    assert st_sa == 200, f"sale APPROVE failed: {st_sa} {b_sa}"
    st_su, b_su, _, _ = client.post("/api/sales/commands", {
        "action": "UNAPPROVE", "requestKey": f"ord-sa-unapp-{run_tag}", "expectedVersion": b_sa["version"], "salesId": sid,
    })
    assert st_su == 200, f"sale UNAPPROVE failed: {st_su} {b_su}"
    st_sv, b_sv, _, _ = client.post("/api/sales/commands", {
        "action": "VOID", "requestKey": f"ord-sa-void-{run_tag}", "expectedVersion": b_su["version"], "salesId": sid,
    })
    assert st_sv == 200, f"sale VOID failed: {st_sv} {b_sv}"

    return {
        "transfer": {"id": tid, "finalStatus": b_tv["status"], "finalVersion": b_tv["version"]},
        "sale": {"id": sid, "finalStatus": b_sv["status"], "finalVersion": b_sv["version"]},
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["test-rehearsal", "formal-post-open", "phase1-check"], required=True)
    ap.add_argument("--base-url", required=True)
    ap.add_argument("--origin", required=True)
    ap.add_argument("--db-container", required=True)
    ap.add_argument("--db-port", type=int, required=True)
    ap.add_argument("--insecure", action="store_true")
    args = ap.parse_args()

    run_tag = time.strftime("%Y%m%d%H%M%S")
    sess_id, token = create_temp_session(args.db_container, args.db_port)
    client = ApiClient(args.base_url, args.origin, token, insecure=args.insecure)
    try:
        out = {"mode": args.mode, "runTag": run_tag}
        if args.mode == "phase1-check":
            out["inventoryBenchmark"] = benchmark_inventory(client, runs=5)
            st_w, b_w, _, _ = client.post("/api/sales/commands", {"action": "VOID", "requestKey": "ro-check", "expectedVersion": 1, "salesId": SA_0039_ID})
            out["writeGuardStatus"] = st_w
            assert st_w == 403, f"Expected 403 view-only guard in phase 1, got {st_w} {b_w}"
        elif args.mode == "test-rehearsal":
            out["restoredAbortedTransfers"] = restore_aborted_rehearsal_transfers(client, args.db_container, args.db_port, run_tag)
            out["inventoryBenchmark"] = benchmark_inventory(client, runs=3)
            out["historicalTransferUnapprove"] = test_historical_transfer_unapprove(client, args.db_container, args.db_port, run_tag)
            out["cashCorrectionSA0039"] = fix_cash_sa0039(client, args.db_container, args.db_port, run_tag)
            out["fiveMainBarcodes"] = enable_five_main_barcodes(client, args.db_container, args.db_port, run_tag)
            out["ordinaryLifecycle"] = test_ordinary_docs_lifecycle(client, args.db_container, args.db_port, run_tag)
            out["masterCounts"] = read_master_counts(args.db_container, args.db_port)
        elif args.mode == "formal-post-open":
            out["cashCorrectionSA0039"] = fix_cash_sa0039(client, args.db_container, args.db_port, run_tag)
            out["fiveMainBarcodes"] = enable_five_main_barcodes(client, args.db_container, args.db_port, run_tag)
            out["historicalTransferUnapprove"] = test_historical_transfer_unapprove(client, args.db_container, args.db_port, run_tag)
            out["inventoryBenchmark"] = benchmark_inventory(client, runs=5)
            out["masterCounts"] = read_master_counts(args.db_container, args.db_port)
        print(json.dumps(out, ensure_ascii=False, indent=2))
    finally:
        delete_temp_session(args.db_container, args.db_port, sess_id)


if __name__ == "__main__":
    main()
