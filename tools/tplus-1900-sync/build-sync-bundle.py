#!/usr/bin/env python3
"""Compile all frozen T+ 2026-11-30 19:00 source artifacts into a self-contained pre-resolved JSON.gz bundle."""
import csv
import gzip
import io
import json
import pathlib
import re
import uuid
import xml.etree.ElementTree as ET
import zipfile

WS = pathlib.Path("/Users/billy/Desktop/Workspace/project-007-业务管理系统")
ROOT = WS / "archive-20261202/naijue-erp-v0.0.1"
DATA_DIR = ROOT / "2026年11月30日19：00T+数据"
REV = ROOT / "outputs/FINAL-TPLUS-20261130-1900-SOURCE-REVIEW"
OLD1111 = WS / "archive-20261202/work/local-takeover-20261021-private-data/unified-cleaning-20261111-1000"
CUR1116 = WS / "archive-20261202/work/local-takeover-20261021-private-data/unified-cleaning-20261116-1100"
OUT_PATH = WS / "naijue-erp/tools/tplus-1900-sync/.sync-1900-bundle.json.gz"

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
FOUR_SUIT_CODES = {"510XF5395661", "510XF5395663", "510XK5399661", "510XK5399663"}
ROW_287213_BARCODE = "95363676261309"
ROW_287213_TARGET_SKU = "5dfa7d4d-9a62-f6ae-50a1-f817880d22e2"
PIBIAO_SKU_ID = "2ab6a100-fe37-4e1a-c2d5-53bc9c33cf6a"
HEIGHT_TO_2XX = {
    "160": "201", "165": "202", "170": "203", "175": "204", "180": "205",
    "185": "206", "190": "207", "195": "208", "200": "209", "205": "210",
}


def load_jsonl_table(path):
    out = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        o = json.loads(line)
        f = o.get("fields", o)
        out[f["id"]] = f
    return out


def read_xlsx_rows(source):
    zf = zipfile.ZipFile(io.BytesIO(source)) if isinstance(source, (bytes, bytearray)) else zipfile.ZipFile(source)
    with zf as z:
        sst = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall("m:si", NS):
                sst.append("".join(t.text or "" for t in si.iter("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t")))

        def col_idx(ref):
            c = 0
            for ch in re.match(r"([A-Z]+)", ref).group(1):
                c = c * 26 + (ord(ch) - 64)
            return c - 1

        sheet = ET.fromstring(z.read("xl/worksheets/sheet1.xml"))
        out = []
        for row in sheet.findall(".//m:sheetData/m:row", NS):
            d = {}
            for cell in row.findall("m:c", NS):
                ci = col_idx(cell.attrib["r"])
                t = cell.attrib.get("t")
                v = cell.find("m:v", NS)
                if v is None:
                    is_el = cell.find("m:is", NS)
                    val = "".join(x.text or "" for x in is_el.iter("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t")) if is_el is not None else ""
                else:
                    val = sst[int(v.text)] if t == "s" else v.text
                d[ci] = val
            out.append(d)
        return out


def parse_stock_xlsx():
    rows = read_xlsx_rows(DATA_DIR / "库存状况查询.xlsx")
    header = rows[2]
    size_cols = {ci: header[ci].strip() for ci in range(7, 119) if header.get(ci, "").strip()}
    cells = []
    warehouses = set()
    total_qty = 0
    for r in rows[4:]:
        wh = (r.get(1) or "").strip()
        code = (r.get(3) or "").strip()
        color = (r.get(6) or "").strip()
        if not wh or not code or wh in ("合计", "小计"):
            continue
        warehouses.add(wh)
        for ci, sz in size_cols.items():
            raw = (r.get(ci) or "").strip()
            if not raw:
                continue
            q = int(round(float(raw)))
            if q == 0:
                continue
            total_qty += q
            cells.append([wh, code, color, sz, q])
    return {
        "warehouseNames": sorted(warehouses),
        "cellCount": len(cells),
        "totalQty": total_qty,
        "cells": cells,
    }


def main():
    tbl_dir = OLD1111 / "package/ready-baseline-scope-r2/tables"
    whs = load_jsonl_table(tbl_dir / "warehouse.jsonl")
    colors = load_jsonl_table(tbl_dir / "color.jsonl")
    fits = load_jsonl_table(tbl_dir / "fit.jsonl")
    sizes = load_jsonl_table(tbl_dir / "size.jsonl")
    prods = load_jsonl_table(tbl_dir / "product.jsonl")
    prods.update(load_jsonl_table(CUR1116 / "compare-r2/new-product-catalogue-01/product.standard-candidate.jsonl"))
    skus = load_jsonl_table(tbl_dir / "sku.jsonl")
    skus.update(load_jsonl_table(CUR1116 / "compare-r2/new-product-catalogue-01/sku.standard-candidate.jsonl"))
    existing_barcodes = load_jsonl_table(tbl_dir / "sku_barcode.jsonl")
    cur_bc_path = CUR1116 / "compare-r2/new-product-catalogue-01/sku_barcode.standard-candidate.jsonl"
    if cur_bc_path.exists():
        existing_barcodes.update(load_jsonl_table(cur_bc_path))

    wh_by_name = {w["name"]: w for w in whs.values()}
    wh_name_by_id = {w["id"]: w["name"] for w in whs.values()}
    for old_wname, new_wname in [("柯桥银泰ST仓库", "合肥银泰中心ST仓库"), ("嘉兴江南大厦ST仓库", "合肥政务银泰ST仓库")]:
        if old_wname in wh_by_name:
            wh_by_name[new_wname] = wh_by_name[old_wname]
            wh_name_by_id[wh_by_name[old_wname]["id"]] = new_wname
    color_by_name = {c["name"]: c for c in colors.values()}
    color_by_code = {c["code"]: c for c in colors.values()}
    fit_by_name = {f["name"]: f for f in fits.values()}
    size_group_members = {}  # sg_id -> set(size_id)
    sgm_path = tbl_dir / "size_group_member.jsonl"
    if sgm_path.exists():
        for line in sgm_path.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            f = json.loads(line)
            f = f.get("fields", f)
            size_group_members.setdefault(f["size_group_id"], set()).add(f["size_id"])
    size_by_code = {z["code"]: z for z in sizes.values()}
    size_by_name = {}
    for z in sizes.values():
        size_by_name.setdefault(z["name"], []).append(z)

    def find_size_in_group(sg_id, name=None, code=None):
        allowed = size_group_members.get(sg_id)
        if code and code in size_by_code:
            z = size_by_code[code]
            if not allowed or z["id"] in allowed:
                return z
        if name and name in size_by_name:
            for z in size_by_name[name]:
                if not allowed or z["id"] in allowed:
                    return z
            return size_by_name[name][0]
        return None

    # 1. 4 new AC-06 suppliers
    m9 = json.loads((REV / "data-preparation/master-9-historical-adoption-02/SCOPED-NATIVE-ROWS.private.json").read_text(encoding="utf-8"))
    sup_969_id = str(uuid.uuid5(uuid.NAMESPACE_URL, "naijue:supplier:AC-06-0969"))
    new_suppliers = [
        {"id": "dae6c3a1-951c-579b-ef70-3599dbaab2d6", "code": "AC-06-0663", "name": "663陈微娟 江苏乐百顿"},
        {"id": sup_969_id, "code": "AC-06-0969", "name": "661陈忠武 金林林 路易黄金马"},
        {"id": str(uuid.uuid5(uuid.NAMESPACE_URL, "naijue:supplier:AC-06-0636")), "code": "AC-06-0636", "name": "636王牌虎"},
        {"id": str(uuid.uuid5(uuid.NAMESPACE_URL, "naijue:supplier:AC-06-0646")), "code": "AC-06-0646", "name": "646"},
    ]

    # 2. 9 new products + 661JK5396311 (newly purchased jacket present in 19:00 stock)
    new_products = [x["fields"] for x in m9["product"]]
    prod_661_id = str(uuid.uuid5(uuid.NAMESPACE_URL, "naijue:product:661JK5396311"))
    new_products.append({
        "id": prod_661_id,
        "product_code": "661JK5396311",
        "name": "短款翻领针织夹克（防寒服）",
        "category_id": "176026d0-c035-8fb5-3391-d1355bd400ab",
        "supplier_id": sup_969_id,
        "season_id": None,
        "season_ids": ["bd677dd4-010d-e05b-0ad9-cf35db7ca700"],
        "size_group_id": "75e62eb6-9d1e-6e19-3ffe-e8224cbb7c6c",
        "default_barcode_scheme_id": "9c584ada-9d42-4159-9e51-208577657021",
        "enabled": True,
        "year": 2026,
        "system_item_code": None,
        "thickness": None,
        "collar_pants_type": None,
        "purchase_price": "200.00",
        "retail_price": "2498.00",
        "wholesale5_price": "330.00",
        "wholesale6_price": "250.00",
        "wholesale7_price": "255.00",
        "wholesale8_price": "300.00",
        "wholesale9_price": "598.00",
        "wholesale10_price": "236.00",
        "minimum_price": "900.00",
        "version": 1,
    })
    for p in new_products:
        prods[p["id"]] = p
    prod_by_code = {p["product_code"]: p for p in prods.values()}

    # 3. 65 (m9) + 6 (gap) + 5 (purchase-only sizes on 4 of m9) + 5 (661JK5396311) = 81 new SKUs & 81 MAIN barcodes
    new_skus_65 = [x["fields"] for x in m9["sku"]]
    new_barcodes_65 = [x["fields"] for x in m9["sku_barcode"]]
    gap_skus_6 = [json.loads(l)["fields"] for l in (REV / "data-preparation/existing-product-six-native-candidates-20261202-01/sku.private.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    gap_barcodes_6 = [json.loads(l)["fields"] for l in (REV / "data-preparation/existing-product-six-native-candidates-20261202-01/sku-barcode.private.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]

    fit_a_id = fit_by_name["A版"]["id"]
    scheme_910 = "9c584ada-9d42-4159-9e51-208577657021"
    extra_10_specs = [
        ("379CS5591882", "上青色", "195/4XL", "95591882522208"),
        ("663ER5598351", "黑色", "170/M", "95598351701203"),
        ("751ER5598638", "黑色", "190/3XL", "95598638701207"),
        ("751ER5598638", "黑色", "195/4XL", "95598638701208"),
        ("965KZ6599183", "深蓝色", "无尺码", "96599183504900"),
        ("661JK5396311", "深藏青", "170/M", "95396311520203"),
        ("661JK5396311", "深藏青", "175/L", "95396311520204"),
        ("661JK5396311", "深藏青", "180/XL", "95396311520205"),
        ("661JK5396311", "深藏青", "185/2XL", "95396311520206"),
        ("661JK5396311", "深藏青", "190/3XL", "95396311520207"),
    ]
    extra_skus_10 = []
    extra_barcodes_10 = []
    for pcode, cname, zname, bcode in extra_10_specs:
        p = prod_by_code[pcode]
        cid = color_by_name[cname]["id"]
        zid = find_size_in_group(p["size_group_id"], name=zname)["id"]
        sid = str(uuid.uuid5(uuid.NAMESPACE_URL, f"naijue:sku:1900:{pcode}:{cname}:A版:{zname}"))
        bid = str(uuid.uuid5(uuid.NAMESPACE_URL, f"naijue:barcode:1900:{bcode}"))
        extra_skus_10.append({
            "id": sid,
            "product_id": p["id"],
            "color_id": cid,
            "fit_id": fit_a_id,
            "size_id": zid,
            "sku_code": f"NJIMP1-{sid}",
            "enabled": True,
            "version": 1,
            "created_operation_id": None,
        })
        extra_barcodes_10.append({
            "id": bid,
            "barcode": bcode,
            "sku_id": sid,
            "barcode_kind": "MAIN",
            "scheme_id": scheme_910,
            "enabled": True,
        })

    all_new_skus = new_skus_65 + gap_skus_6 + extra_skus_10
    all_new_barcodes = new_barcodes_65 + gap_barcodes_6 + extra_barcodes_10

    # Assert 0 barcode collisions against existing DB barcodes & within new barcodes
    existing_bc_set = {b["barcode"] for b in existing_barcodes.values()}
    seen_new_bc = set()
    for b in all_new_barcodes:
        bc = b["barcode"]
        assert bc not in existing_bc_set, f"Barcode collision with existing DB: {bc}"
        assert bc not in seen_new_bc, f"Duplicate new barcode: {bc}"
        seen_new_bc.add(bc)

    for s in all_new_skus:
        skus[s["id"]] = s

    # Build unified SKU lookup indexes
    sku_by_tuple = {}       # (pcode, cname, fname, zname) -> sid
    sku_by_code_tuple = {}  # (pcode, color_id, fit_id, size_id) -> sid
    sku_by_p_c_s = {}       # (pcode, cname, zname) -> [(fname, sid)]
    barcode_to_sku = {b["barcode"]: b["sku_id"] for b in existing_barcodes.values() if b.get("enabled", True)}
    for b in all_new_barcodes:
        if b.get("enabled", True):
            barcode_to_sku[b["barcode"]] = b["sku_id"]

    for sid, s in skus.items():
        p = prods[s["product_id"]]
        pcode = p["product_code"]
        cname = colors[s["color_id"]]["name"]
        fname = fits[s["fit_id"]]["name"]
        zname = sizes[s["size_id"]]["name"]
        sku_by_tuple[(pcode, cname, fname, zname)] = sid
        sku_by_code_tuple[(pcode, s["color_id"], s["fit_id"], s["size_id"])] = sid
        sku_by_p_c_s.setdefault((pcode, cname, zname), []).append((fname, sid))

    # Load canonical 11/11 size bridge & 11/16 resolved inventory coordinate bridge
    size_code_bridge = {}  # (pcode, size_source_code) -> target_size_source_key
    size_name_to_codes = {}
    for z in sizes.values():
        size_name_to_codes.setdefault(z["name"], set()).add(z["code"])
    sg_size_code_bridge = {}  # (sg_id, size_source_code) -> target_size_source_key
    for line in (OLD1111 / "masters/current-sku-identity-bridge.r2.private.jsonl").read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        r = json.loads(line)
        st = r.get("source_tuple") or {}
        pc = st.get("sourceProductCode")
        sc = st.get("sizeSourceCode")
        tk = r.get("targetSizeSourceKey")
        if pc and sc and tk:
            size_code_bridge[(pc, sc)] = tk
            if pc in prod_by_code:
                sg_size_code_bridge.setdefault((prod_by_code[pc]["size_group_id"], sc), tk)

    cur1116_coord_to_sku = {}  # (wh_name, pcode, raw_color, raw_size) -> sku_id
    cur1116_p_c_s_to_sku = {}  # (pcode, raw_color, raw_size) -> sku_id
    for line in (CUR1116 / "compare-r2/inventory-current-target-resolved.r2.private.jsonl").read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        r = json.loads(line)
        src = r.get("source") or {}
        tgt = r.get("target")
        if not (isinstance(tgt, list) and len(tgt) == 2):
            continue
        wh = (src.get("warehouse_name") or "").strip()
        pc = (src.get("product_code") or "").strip()
        col = (src.get("color") or "").strip()
        sz = (src.get("size") or "").strip()
        wh_id_t, sid = tgt[0], tgt[1]
        if wh and wh_id_t and wh not in wh_by_name:
            wh_by_name[wh] = {"id": wh_id_t, "name": wh}
            wh_name_by_id[wh_id_t] = wh
        if sid and sid in skus:
            if wh:
                cur1116_coord_to_sku[(wh, pc, col, sz)] = sid
            cur1116_p_c_s_to_sku.setdefault((pc, col, sz), sid)

    def resolve_sku_by_dim(pcode, cid, fid, raw_sz):
        if not (pcode and cid):
            return None
        s = (raw_sz or "").strip()
        try_fids = [fid, fit_a_id] if fid != fit_a_id else [fit_a_id]
        # Build candidate size_ids in priority order
        cand_zids = []
        # 1. Exact size name match
        for z in size_by_name.get(s, ()):
            cand_zids.append(z["id"])
        # 2. Height -> 201..210 canonical code
        m = re.match(r"^(160|165|170|175|180|185|190|195|200|205)(?:/|\b)", s)
        if m:
            c2xx = HEIGHT_TO_2XX[m.group(1)]
            if c2xx in size_by_code:
                cand_zids.append(size_by_code[c2xx]["id"])
        # 3. 11/11 bridge
        sg_id = prod_by_code[pcode]["size_group_id"] if pcode in prod_by_code else None
        for sc in size_name_to_codes.get(s, ()):
            tk = size_code_bridge.get((pcode, sc)) or (sg_size_code_bridge.get((sg_id, sc)) if sg_id else None)
            if tk and tk in size_by_code:
                cand_zids.append(size_by_code[tk]["id"])
        # 4. Trailing letter/size token e.g. "165/88A L" -> "L", "175/80A(31)" -> "31"
        m_paren = re.search(r"\((\d{2})\)", s)
        if m_paren:
            for z in size_by_name.get(m_paren.group(1), ()):
                cand_zids.append(z["id"])
        parts = s.split()
        if len(parts) >= 2:
            tail = parts[-1]
            for z in size_by_name.get(tail, ()):
                cand_zids.append(z["id"])
            if "/" in tail:
                for z in size_by_name.get(tail.split("/")[-1], ()):
                    cand_zids.append(z["id"])
        if s in ("无尺码", "均码", "F", "FREE"):
            for cand in ("无尺码", "均码"):
                for z in size_by_name.get(cand, ()):
                    cand_zids.append(z["id"])
        # Try exact (pcode, cid, tfid, zid)
        for tfid in try_fids:
            for zid in cand_zids:
                hit = sku_by_code_tuple.get((pcode, cid, tfid, zid))
                if hit:
                    return hit
        # 5. Match against existing SKUs of same (pcode, cid, tfid) by suffix/height
        for tfid in try_fids:
            for (pc2, cid2, fid2, zid2), hit_sid in sku_by_code_tuple.items():
                if pc2 == pcode and cid2 == cid and fid2 == tfid:
                    zn = sizes[zid2]["name"]
                    if (len(parts) >= 2 and (zn == parts[-1] or zn.endswith("/" + parts[-1]))) or (m and zn.startswith(m.group(1) + "/")):
                        return hit_sid
        return None

    def resolve_color_id(raw_color):
        c = (raw_color or "").strip() or "不分色"
        if c in color_by_name:
            return color_by_name[c]["id"]
        if c in color_by_code:
            return color_by_code[c]["id"]
        return None

    # 4. 535 incremental documents (compact headers + pre-resolved 5798 lines + 271 settlements)
    headers_535 = []
    headers_535_map = {}
    for l in (REV / "data-preparation/pending-535-offline-01/HEADER-ISOLATION-CANDIDATES.private.jsonl").read_text(encoding="utf-8").splitlines():
        if not l.strip():
            continue
        h = json.loads(l)
        sh_print = (h.get("sourceHeader") or {}).get("print") or {}
        sh_tpl = (h.get("sourceHeader") or {}).get("template") or {}
        mp = h.get("moneyProjection") or {}
        item = {
            "family": h["family"],
            "targetId": h["identity"]["target_id"],
            "sourceNumber": h["sourceNumber"],
            "sourceBusinessDate": h["sourceBusinessDate"],
            "nativeStatus": h["statusProjection"]["nativeStatus"],
            "btype": "RETURN" if "退" in (sh_print.get("业务类型") or "") else "SALE",
            "warehouseName": sh_print.get("仓库(表头)"),
            "fromWarehouseName": sh_print.get("调出仓库"),
            "toWarehouseName": sh_print.get("调入仓库"),
            "customerCode": sh_tpl.get("*客户编码"),
            "gross": mp.get("grossAmount") or "0",
            "orderDiscount": mp.get("orderDiscount") or "0",
            "netDue": mp.get("netDue") or (mp.get("grossAmount") or "0"),
            "note": sh_tpl.get("备注[1]") or None,
        }
        headers_535.append(item)
        headers_535_map[item["targetId"]] = item

    lines_5798 = []
    unresolved_lines = []
    row_287213_hits = 0
    for l in (REV / "data-preparation/pending-535-actual-review-01/LINE-ISOLATION-INPUTS.private.jsonl").read_text(encoding="utf-8").splitlines():
        if not l.strip():
            continue
        x = json.loads(l)
        sf = x.get("sourceFields") or {}
        rd = x["rawDimensions"]
        pcode = (rd.get("productCode") or "").strip()
        cname = (rd.get("color") or "").strip()
        zname = (rd.get("size") or "").strip()
        fname = (x.get("effectiveHistoricalFit") or "A版").strip()
        bc = (x.get("originalBarcode") or "").strip()

        sid = x.get("currentSelectedSkuId") or x.get("selectedExistingSkuId")
        if bc == ROW_287213_BARCODE and pcode == "329MS5363676":
            sid = ROW_287213_TARGET_SKU
            row_287213_hits += 1
        elif not sid or sid not in skus:
            sid = sku_by_tuple.get((pcode, cname, fname, zname))
            if not sid and bc in barcode_to_sku:
                sid = barcode_to_sku[bc]
            if not sid and pcode in prod_by_code:
                cid = resolve_color_id(cname)
                fid = fit_by_name.get(fname, fit_by_name["A版"])["id"]
                sid = resolve_sku_by_dim(pcode, cid, fid, zname)
            if not sid:
                sid = cur1116_p_c_s_to_sku.get((pcode, cname, zname))
            if not sid:
                cands = sku_by_p_c_s.get((pcode, cname, zname))
                if cands:
                    a_cands = [t[1] for t in cands if t[0] == "A版"]
                    sid = a_cands[0] if a_cands else cands[0][1]

        if not sid or sid not in skus:
            unresolved_lines.append((x["parentTargetId"], pcode, cname, fname, zname, bc))
            continue

        if not headers_535_map[x["parentTargetId"]]["warehouseName"] and rd.get("warehouse"):
            headers_535_map[x["parentTargetId"]]["warehouseName"] = rd.get("warehouse")
        lines_5798.append({
            "family": x["family"],
            "targetId": x["identity"]["target_id"],
            "parentTargetId": x["parentTargetId"],
            "seq": x["sourceLineCandidateId"],
            "resolvedSkuId": sid,
            "qty": int(round(float(x["sourceQuantity"]))),
            "amt": x.get("sourceAmount") or "0",
            "bc": bc or None,
            "dp": sf.get("含税单价") or sf.get("单价") or "0",
            "rp": sf.get("报价"),
            "gift": str(sf.get("赠品") or "0") in ("1", "true", "True", "是"),
        })

    assert not unresolved_lines, f"Unresolved document lines: {len(unresolved_lines)} samples={unresolved_lines[:10]}"

    settlements_271 = []
    for l in (REV / "data-preparation/pending-535-offline-01/SETTLEMENT-SOURCE-OCCURRENCES.private.jsonl").read_text(encoding="utf-8").splitlines():
        if not l.strip():
            continue
        s = json.loads(l)
        settlements_271.append({
            "targetId": s["identity"]["target_id"],
            "parentTargetId": s["parentTargetId"],
            "amount": s["sourceSignedAmount"],
            "accountName": (s.get("sourceFields") or {}).get("*账号名称"),
            "methodCode": (s.get("sourceFields") or {}).get("*结算方式编码"),
            "methodName": (s.get("sourceFields") or {}).get("结算方式"),
        })

    # 5. 37 status-changed-to-approved existing docs
    approve_37 = []
    a37_ids = set()
    for l in (REV / "backend-existing-transactions-37-plus-1-01/APPROVE-37-SCOPE.private.jsonl").read_text(encoding="utf-8").splitlines():
        if not l.strip():
            continue
        a = json.loads(l)
        approve_37.append({"family": a["family"], "targetId": a["nativeTargetId"]})
        a37_ids.add(a["nativeTargetId"])

    # 6. Compute 229 four-suit cells strictly per Billy's ruling:
    #    11/16 baseline = CSV 历史A/历史B -> apply 11/16-11/30 explicit approved movements (535+37)
    #    -> remainder to cell / warehouse-product / warehouse 11/16 existing fit (else A版)
    #    -> only-A SKUs (2 cells) 100% A版; clamp unmarked-baseline negative overshoot when finalQty >= 0
    delta_ab = {}
    for ln in lines_5798:
        s = skus[ln["resolvedSkuId"]]
        pcode = prods[s["product_id"]]["product_code"]
        if pcode not in FOUR_SUIT_CODES:
            continue
        h = headers_535_map[ln["parentTargetId"]]
        if h["nativeStatus"] != "APPROVED":
            continue
        fname = fits[s["fit_id"]]["name"]
        zname = sizes[s["size_id"]]["name"]
        qty = ln["qty"]
        if ln["family"] == "SALES":
            sign = 1 if h["btype"] == "RETURN" else -1
            wh = h["warehouseName"]
            d = delta_ab.setdefault((wh, pcode, zname), [0, 0])
            d[0 if fname == "A版" else 1] += sign * qty
        else:
            for wh, sign in [(h["fromWarehouseName"], -1), (h["toWarehouseName"], 1)]:
                d = delta_ab.setdefault((wh, pcode, zname), [0, 0])
                d[0 if fname == "A版" else 1] += sign * qty

    for fn, hfn, fk in [("sales_line.jsonl", "sales_header.jsonl", "sales_id"), ("transfer_line.jsonl", "transfer_header.jsonl", "transfer_id")]:
        hp, lp = tbl_dir / hfn, tbl_dir / fn
        if hp.exists() and lp.exists():
            hdrs = load_jsonl_table(hp)
            for l in lp.read_text(encoding="utf-8").splitlines():
                if not l.strip():
                    continue
                ln = json.loads(l).get("fields", json.loads(l))
                if ln[fk] in a37_ids and ln[fk] in hdrs:
                    s = skus.get(ln["sku_id"])
                    if s and prods[s["product_id"]]["product_code"] in FOUR_SUIT_CODES:
                        h = hdrs[ln[fk]]
                        pcode = prods[s["product_id"]]["product_code"]
                        fname = fits[s["fit_id"]]["name"]
                        zname = sizes[s["size_id"]]["name"]
                        qty = int(ln["quantity"])
                        if fk == "sales_id":
                            sign = 1 if h["business_type"] == "RETURN" else -1
                            d = delta_ab.setdefault((wh_name_by_id[h["warehouse_id"]], pcode, zname), [0, 0])
                            d[0 if fname == "A版" else 1] += sign * qty
                        else:
                            for wid, sign in [(h["from_warehouse_id"], -1), (h["to_warehouse_id"], 1)]:
                                d = delta_ab.setdefault((wh_name_by_id[wid], pcode, zname), [0, 0])
                                d[0 if fname == "A版" else 1] += sign * qty

    f229_raw = json.loads((REV / "data-preparation/inventory-consistency-continuation-01/FOUR-SUIT-AB-229-DISPLAY-READBACK.json").read_text(encoding="utf-8"))
    csv_rows = list(csv.DictReader((REV / "四款西服西裤-AB版反推候选.csv").open(encoding="utf-8-sig")))
    assert len(f229_raw["cells"]) == 229 and len(csv_rows) == 229

    wh_pcode_hist = {}
    wh_hist = {}
    for cr in csv_rows:
        ha, hb = int(cr["历史A"] or 0), int(cr["历史B"] or 0)
        wp = wh_pcode_hist.setdefault((cr["仓库"], cr["货号"]), [0, 0])
        wp[0] += ha
        wp[1] += hb
        w = wh_hist.setdefault(cr["仓库"], [0, 0])
        w[0] += ha
        w[1] += hb

    suit_229 = []
    suit_229_map = {}
    for jc, cr in zip(f229_raw["cells"], csv_rows):
        cc = jc["candidateCell"]
        wh = cc["warehouse"]
        pcode = cc["productCode"]
        sz = cc["size"]
        orig_color = jc["finalOriginal"]["originalColor"]
        final_q = int(jc["finalOriginal"]["quantity"])
        assert wh == cr["仓库"] and pcode == cr["货号"] and sz == cr["尺码"] and final_q == int(cr["期末合计"])

        ha, hb = int(cr["历史A"] or 0), int(cr["历史B"] or 0)
        da, db = delta_ab.get((wh, pcode, sz), [0, 0])
        obs = {x["fit"]: x["id"] for x in jc["nativeObservedSkus"]}

        if "B版" not in obs:
            fa, fb = final_q, 0
        else:
            a1, b1 = ha + da, hb + db
            rem = final_q - (a1 + b1)
            wp_a, wp_b = wh_pcode_hist[(wh, pcode)]
            w_a, w_b = wh_hist[wh]
            if hb > 0 and ha == 0:
                target = "B"
            elif ha > 0 and hb == 0:
                target = "A"
            elif wp_b > 0 and wp_a == 0:
                target = "B"
            elif wp_a > 0 and wp_b == 0:
                target = "A"
            elif w_b > 0 and w_a == 0:
                target = "B"
            else:
                target = "A"
            if target == "B":
                fa, fb = a1, b1 + rem
            else:
                fa, fb = a1 + rem, b1
            if final_q >= 0 and fb < 0 and fa > 0:
                shift = min(-fb, fa)
                fb += shift
                fa -= shift
            elif final_q >= 0 and fa < 0 and fb > 0:
                shift = min(-fa, fb)
                fa += shift
                fb -= shift

        assert fa + fb == final_q, f"229 sum mismatch: {cc} -> {fa}+{fb} != {final_q}"
        rec = {
            "warehouse": wh,
            "warehouseId": wh_by_name[wh]["id"],
            "productCode": pcode,
            "originalColor": orig_color,
            "normalizedColor": cc["normalizedColor"],
            "size": sz,
            "finalQty": final_q,
            "qtyA": fa,
            "qtyB": fb,
            "skuA": obs.get("A版"),
            "skuB": obs.get("B版"),
        }
        suit_229.append(rec)
        suit_229_map[(wh, pcode, orig_color, sz)] = rec

    # 7. Pre-resolve all 40,080 19:00 stock cells -> targetBalances & canonical expected map for independent verifier
    stock_1900 = parse_stock_xlsx()
    target_balance = {}      # (wh_id, sku_id) -> int
    canonical_expected = {}  # (wh_id, prod_id, color_id, size_id) -> int
    unresolved_stock = []
    suit_229_matched = 0

    for wh_name, pcode, color_name, size_name, qty in stock_1900["cells"]:
        wh = wh_by_name.get(wh_name)
        if not wh:
            unresolved_stock.append(("NO_WH", wh_name, pcode, color_name, size_name, qty))
            continue
        wh_id = wh["id"]

        if pcode in FOUR_SUIT_CODES:
            sc = suit_229_map.get((wh_name, pcode, color_name, size_name))
            if not sc:
                unresolved_stock.append(("NO_SUIT229", wh_name, pcode, color_name, size_name, qty))
                continue
            suit_229_matched += 1
            ref_sku = skus[sc["skuA"]]
            ckey = (wh_id, ref_sku["product_id"], ref_sku["color_id"], ref_sku["size_id"])
            canonical_expected[ckey] = canonical_expected.get(ckey, 0) + qty
            if sc["skuA"]:
                target_balance[(wh_id, sc["skuA"])] = target_balance.get((wh_id, sc["skuA"]), 0) + sc["qtyA"]
            if sc["skuB"] and sc["qtyB"] != 0:
                target_balance[(wh_id, sc["skuB"])] = target_balance.get((wh_id, sc["skuB"]), 0) + sc["qtyB"]
            elif sc["skuB"]:
                target_balance.setdefault((wh_id, sc["skuB"]), 0)
            continue

        # Special approved resolutions
        sid = None
        if pcode == "329MS5363676" and color_name == "烟咖色" and size_name == "135/112A 60/5XL":
            sid = ROW_287213_TARGET_SKU
        elif pcode == "皮标" and size_name == "205/40":
            sid = PIBIAO_SKU_ID
        else:
            # Non-suit: 100% A版
            sid = sku_by_tuple.get((pcode, color_name, "A版", size_name))
            if not sid and pcode in prod_by_code:
                cid = resolve_color_id(color_name)
                sid = resolve_sku_by_dim(pcode, cid, fit_a_id, size_name)
            if not sid:
                cand_sid = cur1116_coord_to_sku.get((wh_name, pcode, color_name, size_name)) or cur1116_p_c_s_to_sku.get((pcode, color_name, size_name))
                if cand_sid and cand_sid in skus:
                    cs = skus[cand_sid]
                    # Enforce A版 if A版 SKU exists for same (product, color, size)
                    sid = sku_by_code_tuple.get((pcode, cs["color_id"], fit_a_id, cs["size_id"])) or cand_sid
            if not sid:
                cands = sku_by_p_c_s.get((pcode, color_name or "不分色", size_name))
                if cands:
                    a_cands = [t[1] for t in cands if t[0] == "A版"]
                    sid = a_cands[0] if a_cands else cands[0][1]

        if not sid or sid not in skus:
            unresolved_stock.append(("NO_SKU", wh_name, pcode, color_name, size_name, qty))
            continue

        s = skus[sid]
        ckey = (wh_id, s["product_id"], s["color_id"], s["size_id"])
        canonical_expected[ckey] = canonical_expected.get(ckey, 0) + qty
        target_balance[(wh_id, sid)] = target_balance.get((wh_id, sid), 0) + qty

    assert not unresolved_stock, f"Unresolved 19:00 stock cells: {len(unresolved_stock)} samples={unresolved_stock[:15]}"
    assert suit_229_matched == 229, f"Expected 229 suit cells matched, got {suit_229_matched}"
    assert sum(target_balance.values()) == stock_1900["totalQty"], (
        f"Total qty mismatch: {sum(target_balance.values())} != {stock_1900['totalQty']}"
    )
    canonical_expected_nonzero = [
        [wid, pid, cid, zid, q]
        for (wid, pid, cid, zid), q in sorted(canonical_expected.items())
        if q != 0
    ]
    assert sum(x[4] for x in canonical_expected_nonzero) == stock_1900["totalQty"]

    # Compact UUID table for targetBalances & expectedCanonicalCells (cuts bundle size ~6x)
    uid_list = []
    uid_idx = {}
    def intern(u):
        i = uid_idx.get(u)
        if i is None:
            i = len(uid_list)
            uid_idx[u] = i
            uid_list.append(u)
        return i

    tb_compact = [[intern(wid), intern(sid), q] for (wid, sid), q in sorted(target_balance.items())]
    ec_compact = [[intern(wid), intern(pid), intern(cid), intern(zid), q] for wid, pid, cid, zid, q in canonical_expected_nonzero]

    bundle = {
        "newSuppliers": new_suppliers,
        "newProducts": new_products,
        "newSkus": all_new_skus,
        "newBarcodes": all_new_barcodes,
        "headers535": headers_535,
        "lines5798": lines_5798,
        "settlements271": settlements_271,
        "approve37": approve_37,
        "suit229": suit_229,
        "stock1900Meta": {
            "warehouseNames": stock_1900["warehouseNames"],
            "rawCellCount": stock_1900["cellCount"],
            "totalQty": stock_1900["totalQty"],
        },
        "uidTable": uid_list,
        "targetBalancesIdx": tb_compact,
        "expectedCanonicalIdx": ec_compact,
    }
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(OUT_PATH, "wt", encoding="utf-8", compresslevel=9) as f:
        json.dump(bundle, f, ensure_ascii=False, separators=(",", ":"))
    print(json.dumps({
        "bundlePath": str(OUT_PATH),
        "bytes": OUT_PATH.stat().st_size,
        "newSuppliers": len(new_suppliers),
        "newProducts": len(new_products),
        "newSkus": len(all_new_skus),
        "newBarcodes": len(all_new_barcodes),
        "headers535": len(headers_535),
        "lines5798": len(lines_5798),
        "row287213Hits": row_287213_hits,
        "settlements271": len(settlements_271),
        "approve37": len(approve_37),
        "stock1900RawCells": stock_1900["cellCount"],
        "stock1900TotalQty": stock_1900["totalQty"],
        "targetBalancePairs": len(tb_compact),
        "expectedCanonicalNonZeroCells": len(canonical_expected_nonzero),
        "suit229": len(suit_229),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
