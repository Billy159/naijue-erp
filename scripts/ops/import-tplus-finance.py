#!/usr/bin/env python3
"""
Idempotent T+ Historical Finance Data Migration Script for naijue-erp.

Reads official T+ archive spreadsheets (using pure Python stdlib: zipfile + xml.etree)
and generates / executes an idempotent transactional SQL migration into naijue_erp.*:
  1. 159 Expense categories + Income categories -> naijue_erp.finance_category
  2. Other parties (personal advances, bank loans, deposits, etc.) -> naijue_erp.other_party
  3. Opening fund balances -> naijue_erp.finance_opening_fund
  4. Opening party balances -> naijue_erp.finance_opening_party
  5. Purchase orders AP & cash-paid bridge -> naijue_erp.finance_purchase_ap_bridge
  6. Historical financial documents (EXPENSE, PAYMENT, RECEIPT, OTHER_INCOME, PARTY_ADJUST,
     plus optional ACCOUNT_TRANSFER & OTHER_RECEIVABLE lists) -> naijue_erp.finance_document*

Safety guarantees:
  - Deterministic UUIDv5 IDs keyed by source natural keys -> 100% safe to re-run.
  - Preserves any TPLUS_HISTORY document already edited/unapproved in ERP (version > 1).
  - Never double-counts retail POS receipts already stored in naijue_erp.sales_settlement.
  - Collapses T+ mall-deduction 2-doc pairs (unpaid AC-05 expense + AC-05 payment from 9xxxx)
    into clean single-step EXPENSE documents settled from 9xxxx accounts.
"""

from __future__ import annotations

import argparse
import datetime as dt
import decimal
import hashlib
import io
import os
import re
import subprocess
import sys
import uuid
import zipfile
import xml.etree.ElementTree as ET
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP

NS_UUID = uuid.UUID("7f3b5c4a-9b0d-4f6a-8c2e-5d1a9f0b3c7e")
XML_NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
DEFAULT_ARCHIVE_DIR = "/Users/billy/Desktop/Workspace/project-007-业务管理系统/archive-20261202/naijue-erp-v0.0.1/2026年11月30日19：00T+数据"
ZERO = Decimal("0.00")


def det_uuid(kind: str, key: str) -> str:
    return str(uuid.uuid5(NS_UUID, f"{kind}:{key}"))


def sql_str(val: str | None) -> str:
    if val is None:
        return "NULL"
    return "'" + val.replace("'", "''") + "'"


_DECIMAL_RE = re.compile(r"^[+-]?(?:\d+(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$")


def to_dec(val: str | None) -> Decimal:
    if not val:
        return ZERO
    s = str(val).strip()
    if not s:
        return ZERO
    if not _DECIMAL_RE.match(s):
        raise ValueError(f"Invalid decimal amount value: {val!r}")
    try:
        raw = Decimal(s.replace(",", ""))
    except decimal.InvalidOperation as exc:
        raise ValueError(f"Invalid decimal amount value: {val!r}") from exc
    q = raw.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    if raw != q:
        raise ValueError(f"Amount has more than 2 decimal places: {val!r}")
    return q


def excel_date_to_iso(val: str | None, fallback: str = "2024-07-01") -> str:
    if val is None or not str(val).strip():
        return fallback
    s = str(val).strip()
    m = re.match(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$", s)
    if m:
        return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
    try:
        serial = float(s)
        if 20000 <= serial <= 80000:
            base = dt.date(1899, 12, 30)
            return (base + dt.timedelta(days=int(serial))).isoformat()
    except ValueError:
        pass
    raise ValueError(f"Unrecognized business date value: {val!r}")


def col_idx(ref: str) -> int:
    m = re.match(r"^([A-Z]+)", ref or "")
    if not m:
        return 0
    n = 0
    for ch in m.group(1):
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def read_xlsx_sheets(source: str | bytes) -> dict[str, list[dict[int, str]]]:
    bio = io.BytesIO(source) if isinstance(source, bytes) else source
    out: dict[str, list[dict[int, str]]] = {}
    with zipfile.ZipFile(bio) as z:
        ss: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall("m:si", XML_NS):
                ss.append("".join(t.text or "" for t in si.findall(".//m:t", XML_NS)))
        wb = ET.fromstring(z.read("xl/workbook.xml"))
        rel_targets: dict[str, str] = {}
        if "xl/_rels/workbook.xml.rels" in z.namelist():
            rels_root = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
            for rel in rels_root:
                rid = rel.attrib.get("Id")
                target = rel.attrib.get("Target")
                if rid and target:
                    clean = target.lstrip("/")
                    if not clean.startswith("xl/"):
                        clean = f"xl/{clean}"
                    rel_targets[rid] = os.path.normpath(clean).replace("\\", "/")
        fallback_files = sorted(
            [n for n in z.namelist() if re.match(r"^xl/worksheets/sheet\d+\.xml$", n)],
            key=lambda x: int(re.search(r"(\d+)", x).group(1)),
        )
        r_id_attr = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
        sheet_pairs: list[tuple[str, str]] = []
        for idx, s in enumerate(wb.findall(".//m:sheets/m:sheet", XML_NS)):
            name = s.attrib.get("name", f"sheet{idx+1}")
            rid = s.attrib.get(r_id_attr)
            sf = rel_targets.get(rid, "") if rid else ""
            if not sf or sf not in z.namelist():
                sf = fallback_files[idx] if idx < len(fallback_files) else ""
            if sf and sf in z.namelist():
                sheet_pairs.append((name, sf))
        for name, sf in sheet_pairs:
            root = ET.fromstring(z.read(sf))
            rows: list[dict[int, str]] = []
            for row in root.findall(".//m:sheetData/m:row", XML_NS):
                cells: dict[int, str] = {}
                for c in row.findall("m:c", XML_NS):
                    idx = col_idx(c.attrib.get("r", ""))
                    t = c.attrib.get("t")
                    v = c.find("m:v", XML_NS)
                    if v is not None and v.text is not None:
                        val = ss[int(v.text)] if t == "s" else v.text
                    else:
                        ie = c.find("m:is", XML_NS)
                        val = "".join(x.text or "" for x in ie.findall(".//m:t", XML_NS)) if ie is not None else ""
                    if val != "":
                        cells[idx] = val.strip()
                rows.append(cells)
            out[name] = rows
    return out


def read_zip_member_xlsx(zip_path: str, target_substring: str) -> dict[str, list[dict[int, str]]]:
    with zipfile.ZipFile(zip_path) as outer:
        for info in outer.infolist():
            try:
                decoded = info.filename.encode("cp437").decode("gbk")
            except Exception:
                decoded = info.filename
            if target_substring in decoded:
                return read_xlsx_sheets(outer.read(info.filename))
    raise FileNotFoundError(f"{target_substring} not found in {zip_path}")


def rows_as_dicts(
    raw_rows: list[dict[int, str]],
    header_match: str,
    *,
    require_header: bool = False,
    required_all_cols: tuple[str, ...] = (),
    required_any_cols: tuple[str, ...] = (),
) -> list[dict[str, str]]:
    header_idx = -1
    substring_match_idx = -1
    fallback_candidate_idx = -1
    for i, r in enumerate(raw_rows[:10]):
        if len(r) < 2:
            continue
        exact_hit = any(v.lstrip("*").strip() == header_match for v in r.values())
        sub_hit = exact_hit or any(len(v) <= 24 and header_match in v for v in r.values())
        if not sub_hit:
            continue
        cand_vals = {name.lstrip("*").strip() for name in r.values()}
        has_all = all(col in cand_vals for col in required_all_cols)
        has_any = (not required_any_cols) or any(col in cand_vals for col in required_any_cols)
        if has_all and has_any:
            if exact_hit:
                header_idx = i
                break
            if substring_match_idx < 0:
                substring_match_idx = i
        elif fallback_candidate_idx < 0:
            fallback_candidate_idx = i
    if header_idx < 0 and substring_match_idx >= 0:
        header_idx = substring_match_idx
    if header_idx < 0:
        if fallback_candidate_idx >= 0:
            fb_vals = {name.lstrip("*").strip() for name in raw_rows[fallback_candidate_idx].values()}
            for col in required_all_cols:
                if col not in fb_vals:
                    raise ValueError(f"Unrecognized worksheet format: required column {col!r} not found")
            if required_any_cols and not any(col in fb_vals for col in required_any_cols):
                raise ValueError(f"Unrecognized worksheet format: none of required columns {required_any_cols!r} found")
        if require_header or any(r for r in raw_rows):
            raise ValueError(f"Unrecognized worksheet format: required header {header_match!r} not found")
        return []
    headers = {idx: name.lstrip("*").strip() for idx, name in raw_rows[header_idx].items()}
    result: list[dict[str, str]] = []
    for r in raw_rows[header_idx + 1:]:
        if not r:
            continue
        item = {headers[idx]: val for idx, val in r.items() if idx in headers}
        if any(item.values()):
            result.append(item)
    return result


def classify_expense_stat_group(code: str, name: str, parent_name: str = "") -> str:
    text = f"{code} {name} {parent_name}"
    if re.search(r"工资|薪|提成|社保|公积金|奖金|福利|津贴|补贴|餐补|社保|医保|工会|招聘|培训|加班|劳务|人力|员工", text):
        return "STAFF_PAYROLL"
    if re.search(r"房租|租金|扣点|保底|抽成|联营|商场提成|专柜|摊位|场地|柜台|进场|合同费|条码费|管理费|促销费|庆典|活动费|广告|宣传|推广|陈列|道具|装修|撤柜", text):
        return "MALL_RENT_COMM"
    if re.search(r"水电|电费|水费|物业|卫生|清洁|空调|暖气|网络|宽带|电话|收银|pos|刷卡|手续费|刷卡费|商场|POS|保洁|垃圾|维护|维修|消杀", text, re.I):
        return "MALL_UTILITY_MISC"
    if re.search(r"运费|快递|物流|顺丰|邮政|德邦|中通|圆通|韵达|申通|极兔|托运|仓储|仓库|打包|包装|纸箱|袋|衣架|吊牌|辅料|耗材|装卸|搬运|发货|调货|邮费", text):
        return "LOGISTICS_WAREHOUSE"
    return "TRAVEL_OFFICE_TAX"


def classify_other_party_category(code: str, name: str, group_name: str = "") -> str:
    text = f"{code} {name} {group_name}"
    if re.search(r"贷款|借款|银行|工行|农行|建行|中行|招行|交行|浦发|民生|兴业|平安|中信|信贷|金融", text):
        return "银行借贷"
    if re.search(r"押金|保证金|质保金|商场|百货|银泰|大厦|广场|物业|房东|租", text):
        return "押金及其他"
    return "个人及内部"


def load_db_lookup(psql_cmd: list[str]) -> dict[str, dict[str, str]]:
    """Fetch existing supplier, customer, hall, payment_account UUID mappings from live DB."""
    sql = """
    SELECT 'supplier_code' AS k, code AS key_val, id::text AS id FROM naijue_erp.supplier
    UNION ALL SELECT 'supplier_name', name, id::text FROM naijue_erp.supplier
    UNION ALL SELECT 'customer_code', code, id::text FROM naijue_erp.customer
    UNION ALL SELECT 'customer_name', name, id::text FROM naijue_erp.customer
    UNION ALL SELECT 'hall_name', name, id::text FROM naijue_erp.hall
    UNION ALL SELECT 'account_name', name, id::text FROM naijue_erp.payment_account
    UNION ALL SELECT 'sales_number', number, id::text FROM naijue_erp.sales_header
    """
    proc = subprocess.run(
        [*psql_cmd, "-At", "-F", "\t", "-c", sql],
        capture_output=True,
        text=True,
        check=True,
    )
    out: dict[str, dict[str, str]] = defaultdict(dict)
    for line in proc.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) == 3:
            out[parts[0]][parts[1].strip()] = parts[2].strip()
    return out


def build_migration_sql(
    archive_dir: str,
    db_lookup: dict[str, dict[str, str]],
    bank_transfers_xlsx: str | None = None,
    other_receivables_xlsx: str | None = None,
) -> tuple[str, dict[str, int]]:
    z1 = os.path.join(archive_dir, "导出数据1.zip")
    z3 = os.path.join(archive_dir, "导出数据3.zip")
    docs_dir = os.path.join(archive_dir, "单据")

    sup_by_code = db_lookup.get("supplier_code", {})
    sup_by_name = db_lookup.get("supplier_name", {})
    ambiguous_sup_names = set(db_lookup.get("ambiguous_supplier_name", {}).keys())
    cust_by_code = db_lookup.get("customer_code", {})
    cust_by_name = db_lookup.get("customer_name", {})
    ambiguous_cust_names = set(db_lookup.get("ambiguous_customer_name", {}).keys())
    hall_by_name = db_lookup.get("hall_name", {})
    ambiguous_hall_names = set(db_lookup.get("ambiguous_hall_name", {}).keys())
    acc_by_name = db_lookup.get("account_name", {})
    ambiguous_acc_names = set(db_lookup.get("ambiguous_account_name", {}).keys())
    existing_cat_by_key = db_lookup.get("finance_category", {})
    existing_other_by_code = db_lookup.get("other_party_code", {})
    existing_other_by_name = db_lookup.get("other_party_name", {})
    ambiguous_other_party_names = set(db_lookup.get("ambiguous_other_party_name", {}).keys())
    def infer_legacy_source_number(existing_num: str, doc_id: str, raw_src: str) -> str | None:
        if not raw_src or ":" in raw_src or raw_src == "QTYF-305":
            return None
        for prefix, key in (
            ("PS", f"TPLUS_PS_NS:{raw_src}"),
            ("PS", f"TPLUS_PS_CASH:{raw_src}"),
            ("BE", f"TPLUS_BE:{raw_src}"),
            ("BE", f"TPLUS_BE_AP:{raw_src}"),
            ("BE", f"TPLUS_BE_RF:{raw_src}"),
            ("FK", f"TPLUS_FK:{raw_src}"),
            ("FK", f"TPLUS_FK_DR:{raw_src}"),
            ("SK", f"TPLUS_SK:{raw_src}"),
            ("SK", f"TPLUS_SK_DR:{raw_src}"),
            ("SR", f"TPLUS_SR:{raw_src}"),
            ("SR", f"TPLUS_SR_LOAN:{raw_src}"),
            ("SR", f"TPLUS_SR_REFUND:{raw_src}"),
            ("SR", f"TPLUS_SR_EXOUT:{raw_src}"),
            ("SR", f"TPLUS_SR_EXIN:{raw_src}"),
            ("SR", f"TPLUS_SR_ZERO_IN:{raw_src}"),
            ("SR", f"TPLUS_SR_AP:{raw_src}"),
            ("BT", f"TPLUS_BT:{raw_src}"),
            ("OR", f"TPLUS_OR:{raw_src}"),
        ):
            if doc_id == det_uuid("finance_doc", key):
                return f"{prefix}:{raw_src}"
        m_cash = re.search(r"#CASH(\d+)$", existing_num)
        if m_cash and doc_id == det_uuid("finance_doc", f"TPLUS_PS_CASH:{raw_src}#CASH{int(m_cash.group(1))}"):
            return f"PS:{raw_src}"
        m_zz = re.search(r"-ZZ(\d+)$", existing_num)
        if m_zz:
            zz_idx = int(m_zz.group(1))
            for prefix, xfer_key in (
                ("PS", f"TPLUS_PS_XFER:{raw_src}:{zz_idx}"),
                ("BE", f"TPLUS_BE_XFER:{raw_src}:{zz_idx}"),
                ("FK", f"TPLUS_FK_XFER:{raw_src}:{zz_idx}"),
                ("SK", f"TPLUS_SK_XFER:{raw_src}:{zz_idx}"),
                ("SR", f"TPLUS_SR_XFER:{raw_src}:{zz_idx}"),
            ):
                if doc_id == det_uuid("finance_doc", xfer_key):
                    return f"{prefix}:{raw_src}"
        return None

    existing_doc_meta_by_number: dict[str, tuple[str, str]] = {}
    existing_doc_meta_by_source: dict[str, list[tuple[str, str]]] = defaultdict(list)
    legacy_source_upgrades: list[tuple[str, str, str]] = []
    for num_key, meta_val in db_lookup.get("existing_doc_meta", {}).items():
        if "|" in meta_val:
            doc_id_part, src_part = meta_val.split("|", 1)
            inferred_src = infer_legacy_source_number(num_key, doc_id_part, src_part)
            effective_src = inferred_src or src_part
            if inferred_src:
                legacy_source_upgrades.append((doc_id_part, src_part, inferred_src))
            existing_doc_meta_by_number[num_key] = (doc_id_part, effective_src)
            if effective_src:
                existing_doc_meta_by_source[effective_src].append((num_key, doc_id_part))
    existing_other_code_by_id = {v: k for k, v in existing_other_by_code.items()}
    existing_other_name_by_code = {
        existing_other_code_by_id[pid]: nm
        for nm, pid in existing_other_by_name.items()
        if pid in existing_other_code_by_id
    }

    # Helper: exact name match first, then unique numeric prefix (never silently pick one of multiple colliding names/prefixes)
    acc_by_code: dict[str, str] = {}
    ambiguous_acc_codes: set[str] = set()
    for dup_name in ambiguous_acc_names:
        m = re.match(r"^(\d{4,6})", dup_name)
        if m:
            ambiguous_acc_codes.add(m.group(1))
    for aname, aid in acc_by_name.items():
        if aname in ambiguous_acc_names:
            continue
        m = re.match(r"^(\d{4,6})", aname)
        if m:
            code_prefix = m.group(1)
            if code_prefix in acc_by_code and acc_by_code[code_prefix] != aid:
                ambiguous_acc_codes.add(code_prefix)
            else:
                acc_by_code[code_prefix] = aid
    for dup_code in ambiguous_acc_codes:
        acc_by_code.pop(dup_code, None)

    def find_account_id(name: str | None) -> str | None:
        if not name:
            return None
        s = name.strip()
        if s in ambiguous_acc_names:
            stats["ambiguous_accounts"] += 1
            return None
        if s in acc_by_name:
            return acc_by_name[s]
        m = re.match(r"^(\d{4,6})", s)
        if m:
            if m.group(1) in ambiguous_acc_codes:
                stats["ambiguous_accounts"] += 1
                return None
            if m.group(1) in acc_by_code:
                return acc_by_code[m.group(1)]
        matches = [aid for aname, aid in acc_by_name.items() if s in aname or aname in s]
        ambiguous_hits = [aname for aname in ambiguous_acc_names if s in aname or aname in s]
        if ambiguous_hits:
            stats["ambiguous_accounts"] += 1
            return None
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            stats["ambiguous_accounts"] += 1
        return None

    def find_hall_id(dept_code: str, dept_name: str) -> str | None:
        if not dept_name:
            return None
        dn = dept_name.strip()
        # Exact hall match ALWAYS takes precedence over HQ keyword heuristics (e.g. a real store named "义乌市场店")
        if dn in ambiguous_hall_names:
            raise ValueError(f"Ambiguous hall name {dn!r} for department ({dept_code!r}, {dept_name!r})")
        if dn in hall_by_name:
            return hall_by_name[dn]
        # Non-store HQ departments fold into HQ (None)
        if re.search(r"财务|总经办|电商|商品中心|采购中心|配送中心|行政|人事|总部|研发|设计|市场|仓库|总仓", dn):
            return None
        matches = [hid for hname, hid in hall_by_name.items() if dn in hname or hname in dn]
        ambiguous_hits = [hname for hname in ambiguous_hall_names if dn in hname or hname in dn]
        if ambiguous_hits or len(matches) > 1:
            raise ValueError(
                f"Ambiguous hall match for department ({dept_code!r}, {dept_name!r}): "
                f"matched {len(matches) + len(ambiguous_hits)} halls"
            )
        if len(matches) == 1:
            return matches[0]
        return None

    lines: list[str] = [
        "\\set ON_ERROR_STOP on",
        "-- Auto-generated idempotent T+ Historical Finance Migration SQL",
        "BEGIN;",
        "SET LOCAL search_path = pg_catalog, naijue_erp;",
        # Use EXCLUSIVE mode (blocks ROW SHARE / SELECT FOR UPDATE and writes, permits plain SELECT reads)
        # so live finance commands cannot acquire row locks before UPDATE and deadlock with the import.
        "LOCK TABLE naijue_erp.finance_document, naijue_erp.finance_purchase_ap_bridge, naijue_erp.finance_opening_fund, naijue_erp.finance_opening_party, naijue_erp.finance_category, naijue_erp.other_party IN EXCLUSIVE MODE;",
        "CREATE TEMP TABLE _tplus_inserted_docs (doc_id uuid PRIMARY KEY) ON COMMIT DROP;",
    ]
    preamble_insert_idx = len(lines)
    incoming_doc_specs: list[tuple[str, str, tuple[str, ...], str | None]] = []
    stats: dict[str, int] = defaultdict(int)

    # 1. Categories: 费用.xlsx + 收入.xlsx
    exp_cat_rows = rows_as_dicts(next(iter(read_zip_member_xlsx(z1, "费用.xlsx").values())), "费用编码")
    inc_cat_rows = rows_as_dicts(next(iter(read_zip_member_xlsx(z1, "收入.xlsx").values())), "收入编码")

    cat_id_by_key: dict[tuple[str, str], str] = {}
    cat_key_by_id: dict[str, tuple[str, str]] = {}
    parent_codes_used: set[tuple[str, str]] = set()
    for r in exp_cat_rows:
        if r.get("上级费用编码"):
            parent_codes_used.add(("EXPENSE", r["上级费用编码"]))
    for r in inc_cat_rows:
        if r.get("上级收入编码"):
            parent_codes_used.add(("INCOME", r["上级收入编码"]))

    # First pass insert categories without parent_id, second pass wire parent_id
    for r in exp_cat_rows:
        code = r.get("费用编码", "").strip()
        name = r.get("费用名称", "").strip()
        if not code or not name:
            continue
        cid = existing_cat_by_key.get(f"EXPENSE:{code}") or det_uuid("finance_category", f"EXPENSE:{code}")
        cat_id_by_key[("EXPENSE", code)] = cid
        cat_key_by_id[cid] = ("EXPENSE", code)
        group = classify_expense_stat_group(code, name, r.get("上级费用", ""))
        enabled = r.get("停用", "0") != "1"
        is_leaf = ("EXPENSE", code) not in parent_codes_used
        lines.append(
            f"INSERT INTO naijue_erp.finance_category (id, kind, code, name, parent_id, stat_group, is_leaf, enabled, version) "
            f"VALUES ({sql_str(cid)}::uuid, 'EXPENSE', {sql_str(code)}, {sql_str(name)}, NULL, {sql_str(group)}, {'true' if is_leaf else 'false'}, {'true' if enabled else 'false'}, 1) "
            f"ON CONFLICT (kind, code) DO UPDATE SET name = EXCLUDED.name, stat_group = EXCLUDED.stat_group, "
            f"enabled = EXCLUDED.enabled, "
            f"is_leaf = (EXCLUDED.is_leaf AND NOT EXISTS (SELECT 1 FROM naijue_erp.finance_category ch WHERE ch.parent_id = naijue_erp.finance_category.id)) "
            f"WHERE naijue_erp.finance_category.version = 1;"
        )
        stats["expense_categories"] += 1

    for r in exp_cat_rows:
        code = r.get("费用编码", "").strip()
        pcode = r.get("上级费用编码", "").strip()
        if code and pcode and ("EXPENSE", pcode) in cat_id_by_key:
            lines.append(
                f"UPDATE naijue_erp.finance_category c "
                f"SET parent_id = p.id "
                f"FROM naijue_erp.finance_category p "
                f"WHERE c.kind = 'EXPENSE' AND c.code = {sql_str(code)} AND c.version = 1 "
                f"AND p.kind = 'EXPENSE' AND p.code = {sql_str(pcode)};"
            )
        elif code and not pcode:
            lines.append(
                f"UPDATE naijue_erp.finance_category "
                f"SET parent_id = NULL "
                f"WHERE kind = 'EXPENSE' AND code = {sql_str(code)} AND version = 1 AND parent_id IS NOT NULL;"
            )

    for r in inc_cat_rows:
        code = r.get("收入编码", "").strip()
        name = r.get("收入名称", "").strip()
        if not code or not name:
            continue
        cid = existing_cat_by_key.get(f"INCOME:{code}") or det_uuid("finance_category", f"INCOME:{code}")
        cat_id_by_key[("INCOME", code)] = cid
        cat_key_by_id[cid] = ("INCOME", code)
        enabled = r.get("停用", "0") != "1"
        is_leaf = ("INCOME", code) not in parent_codes_used
        lines.append(
            f"INSERT INTO naijue_erp.finance_category (id, kind, code, name, parent_id, stat_group, is_leaf, enabled, version) "
            f"VALUES ({sql_str(cid)}::uuid, 'INCOME', {sql_str(code)}, {sql_str(name)}, NULL, 'INCOME_OTHER', {'true' if is_leaf else 'false'}, {'true' if enabled else 'false'}, 1) "
            f"ON CONFLICT (kind, code) DO UPDATE SET name = EXCLUDED.name, enabled = EXCLUDED.enabled WHERE naijue_erp.finance_category.version = 1;"
        )
        stats["income_categories"] += 1

    for r in inc_cat_rows:
        code = r.get("收入编码", "").strip()
        pcode = r.get("上级收入编码", "").strip()
        if code and pcode and ("INCOME", pcode) in cat_id_by_key:
            lines.append(
                f"UPDATE naijue_erp.finance_category c "
                f"SET parent_id = p.id "
                f"FROM naijue_erp.finance_category p "
                f"WHERE c.kind = 'INCOME' AND c.code = {sql_str(code)} AND c.version = 1 "
                f"AND p.kind = 'INCOME' AND p.code = {sql_str(pcode)};"
            )
        elif code and not pcode:
            lines.append(
                f"UPDATE naijue_erp.finance_category "
                f"SET parent_id = NULL "
                f"WHERE kind = 'INCOME' AND code = {sql_str(code)} AND version = 1 AND parent_id IS NOT NULL;"
            )

    # Recompute is_leaf truthfully AFTER all parent_id moves/inserts so both app-added children and
    # moved children keep every category's is_leaf flag consistent with live parent_id references.
    lines.append(
        "UPDATE naijue_erp.finance_category p "
        "SET is_leaf = NOT EXISTS (SELECT 1 FROM naijue_erp.finance_category c WHERE c.parent_id = p.id) "
        "WHERE p.is_leaf IS DISTINCT FROM (NOT EXISTS (SELECT 1 FROM naijue_erp.finance_category c WHERE c.parent_id = p.id));"
    )

    # Default income category used solely when converting red-ink expense refunds into OTHER_INCOME
    default_inc_cat = cat_id_by_key.get(("INCOME", "001")) or next((v for (k, _), v in cat_id_by_key.items() if k == "INCOME"), None)

    # 2. Parties & Other Parties
    tplus_parties = rows_as_dicts(next(iter(read_zip_member_xlsx(z1, "往来单位.xlsx").values())), "往来单位编码")
    other_party_by_code: dict[str, str] = {}
    other_party_by_name: dict[str, str] = {}
    other_party_code_by_id: dict[str, str] = {}
    other_party_sql_emitted: set[str] = set()

    def ensure_other_party(code: str, name: str, group_name: str = "") -> str:
        raw_code = (code or "").strip()
        explicit_name = (name or "").strip()
        if raw_code:
            # Explicit code always keys strictly by code (never merge distinct codes that share a name)
            clean_code = raw_code
            clean_name = explicit_name or existing_other_name_by_code.get(clean_code) or clean_code
            if clean_code in other_party_by_code:
                return other_party_by_code[clean_code]
        else:
            clean_name = explicit_name or raw_code
            if clean_name in ambiguous_other_party_names:
                raise ValueError(f"Ambiguous other_party name without code: {clean_name!r}")
            staged_pid = other_party_by_name.get(clean_name)
            existing_pid = existing_other_by_name.get(clean_name)
            if staged_pid and existing_pid and staged_pid != existing_pid:
                ambiguous_other_party_names.add(clean_name)
                other_party_by_name.pop(clean_name, None)
                raise ValueError(f"Ambiguous other_party name without code (matches both staged and existing records): {clean_name!r}")
            if staged_pid:
                return staged_pid
            if existing_pid and existing_pid in existing_other_code_by_id:
                clean_code = existing_other_code_by_id[existing_pid]
            else:
                name_hash = hashlib.sha256(clean_name.encode("utf-8")).hexdigest()[:8].upper()
                clean_code = f"WL-{name_hash}"
            if clean_code in other_party_by_code:
                return other_party_by_code[clean_code]
        pid = existing_other_by_code.get(clean_code) or det_uuid("other_party", clean_code)
        other_party_by_code[clean_code] = pid
        other_party_code_by_id[pid] = clean_code
        prev_named_pid = other_party_by_name.get(clean_name)
        existing_named_pid = existing_other_by_name.get(clean_name)
        if (prev_named_pid is not None and prev_named_pid != pid) or (existing_named_pid is not None and existing_named_pid != pid):
            ambiguous_other_party_names.add(clean_name)
            other_party_by_name.pop(clean_name, None)
        elif clean_name not in ambiguous_other_party_names:
            other_party_by_name[clean_name] = pid
        if clean_code not in other_party_sql_emitted:
            other_party_sql_emitted.add(clean_code)
            cat = classify_other_party_category(clean_code, clean_name, group_name)
            conflict_sql = (
                "ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name WHERE naijue_erp.other_party.version = 1;"
                if explicit_name
                else "ON CONFLICT (code) DO NOTHING;"
            )
            lines.append(
                f"INSERT INTO naijue_erp.other_party (id, code, name, category, enabled, version) "
                f"VALUES ({sql_str(pid)}::uuid, {sql_str(clean_code)}, {sql_str(clean_name)}, {sql_str(cat)}, true, 1) "
                f"{conflict_sql}"
            )
            stats["other_parties"] += 1
        return pid

    def sql_party_id_expr(pkind: str | None, pid: str | None) -> str:
        if not pid:
            return "NULL"
        if pkind == "OTHER_PARTY" and pid in other_party_code_by_id:
            return f"(SELECT id FROM naijue_erp.other_party WHERE code = {sql_str(other_party_code_by_id[pid])})"
        return f"{sql_str(pid)}::uuid"

    # Pre-seed other_party for AC-09 (个人/内部), AC-11 (押金), 银行借贷, and any non-supplier/non-customer parties
    party_group_by_code: dict[str, str] = {}
    for r in tplus_parties:
        code = r.get("往来单位编码", "").strip()
        name = r.get("往来单位名称", "").strip()
        grp = r.get("所属类别", "").strip()
        if not code or not name:
            continue
        party_group_by_code[code] = grp
        if code.startswith(("AC-09", "AC-10", "AC-11", "AC-08")) or re.search(r"贷款|借款|保证金|押金|员工|对公", name):
            if code not in sup_by_code and code not in cust_by_code:
                ensure_other_party(code, name, grp)

    # Always ensure dedicated treasury/other-party accounts for bank loans and CDs/deposits
    bank_loan_party_id = ensure_other_party("WL-LOAN-BANK", "银行贷款往来（T+历史）", "银行借贷")
    cd_invest_party_id = ensure_other_party("WL-CD-INVEST", "大额存单及定期往来（T+历史）", "银行借贷")

    def resolve_party(code: str, name: str, prefer: str = "SUPPLIER") -> tuple[str, str]:
        c = (code or "").strip()
        n = (name or "").strip()
        if not c and not n:
            raise ValueError("Missing counterparty code and name; cannot fabricate empty other_party")
        # Exact code match across ALL THREE party tables ALWAYS takes precedence over name match
        if prefer == "SUPPLIER":
            if c in sup_by_code:
                return ("SUPPLIER", sup_by_code[c])
            if c in cust_by_code:
                return ("CUSTOMER", cust_by_code[c])
            if c and (c in other_party_by_code or c in existing_other_by_code):
                return ("OTHER_PARTY", ensure_other_party(c, n, party_group_by_code.get(c, "")))
        elif prefer == "CUSTOMER":
            if c in cust_by_code:
                return ("CUSTOMER", cust_by_code[c])
            if c in sup_by_code:
                return ("SUPPLIER", sup_by_code[c])
            if c and (c in other_party_by_code or c in existing_other_by_code):
                return ("OTHER_PARTY", ensure_other_party(c, n, party_group_by_code.get(c, "")))
        else:
            if c and (c in other_party_by_code or c in existing_other_by_code):
                return ("OTHER_PARTY", ensure_other_party(c, n, party_group_by_code.get(c, "")))
            if c in cust_by_code:
                return ("CUSTOMER", cust_by_code[c])
            if c in sup_by_code:
                return ("SUPPLIER", sup_by_code[c])

        # Name fallback: fail closed if the name is ambiguous within any table OR collides across party kinds
        if n in ambiguous_sup_names or n in ambiguous_cust_names or n in ambiguous_other_party_names:
            raise ValueError(f"Ambiguous counterparty name for unmatched code {c!r}: {n!r}")
        name_hits: list[tuple[str, str]] = []
        if n in sup_by_name:
            name_hits.append(("SUPPLIER", sup_by_name[n]))
        if n in cust_by_name:
            name_hits.append(("CUSTOMER", cust_by_name[n]))
        if n and (n in other_party_by_name or n in existing_other_by_name):
            name_hits.append(("OTHER_PARTY", other_party_by_name.get(n) or existing_other_by_name[n]))
        if len(name_hits) > 1:
            raise ValueError(
                f"Ambiguous counterparty name {n!r} (code={c!r}): matches multiple party kinds "
                f"{[k for k, _ in name_hits]}; provide an exact party code"
            )
        if len(name_hits) == 1:
            return name_hits[0]
        pid = ensure_other_party(c, n, party_group_by_code.get(c, ""))
        return ("OTHER_PARTY", pid)

    # 3. Opening Fund Balances (导出数据3.zip -> 现金银行期初余额.xlsx)
    lines.append("CREATE TEMP TABLE _tplus_opening_funds (payment_account_id uuid PRIMARY KEY) ON COMMIT DROP;")
    fund_open_rows = rows_as_dicts(
        next(iter(read_zip_member_xlsx(z3, "现金银行期初余额.xlsx").values())),
        "账号",
        require_header=True,
        required_all_cols=("余额",),
        required_any_cols=("账号名称", "账号"),
    )
    seen_opening_fund_accounts: dict[str, str] = {}
    for r in fund_open_rows:
        acc_name = r.get("账号名称") or r.get("账号") or ""
        bal = to_dec(r.get("余额"))
        aid = find_account_id(acc_name)
        if not aid:
            if not acc_name.strip() and bal == ZERO:
                continue
            raise ValueError(f"Unmatched payment account {acc_name!r} in opening fund balances (balance={bal})")
        if aid in seen_opening_fund_accounts:
            raise ValueError(
                f"Duplicate opening fund rows map to the same payment_account {aid}: "
                f"{seen_opening_fund_accounts[aid]!r} vs {acc_name!r}"
            )
        seen_opening_fund_accounts[aid] = acc_name
        lines.append(f"INSERT INTO _tplus_opening_funds (payment_account_id) VALUES ({sql_str(aid)}::uuid) ON CONFLICT DO NOTHING;")
        lines.append(
            f"INSERT INTO naijue_erp.finance_opening_fund (payment_account_id, opening_date, amount, note) "
            f"VALUES ({sql_str(aid)}::uuid, '2024-06-30'::date, {bal}, 'T+ 现金银行期初余额') "
            f"ON CONFLICT (payment_account_id) DO UPDATE SET opening_date = EXCLUDED.opening_date, amount = EXCLUDED.amount;"
        )
        stats["opening_funds"] += 1
    lines.append(
        "DELETE FROM naijue_erp.finance_opening_fund f "
        "WHERE f.note = 'T+ 现金银行期初余额' "
        "AND NOT EXISTS (SELECT 1 FROM _tplus_opening_funds cur WHERE cur.payment_account_id = f.payment_account_id);"
    )

    # 4. Opening Party Balances (导出数据3.zip -> 往来期初余额.xlsx: 应收期初 + 应付期初)
    party_open_sheets = read_zip_member_xlsx(z3, "往来期初余额.xlsx")
    if not any("应收" in sn for sn in party_open_sheets) or not any("应付" in sn for sn in party_open_sheets):
        raise ValueError(f"Opening party workbook must contain both 应收 and 应付 sheets; found {list(party_open_sheets.keys())!r}")
    opening_party_net: dict[tuple[str, str], tuple[str | None, Decimal]] = {}

    for sheet_name, raw_rows in party_open_sheets.items():
        is_ap = "应付" in sheet_name
        req_open = "应收" in sheet_name or "应付" in sheet_name
        parsed = rows_as_dicts(
            raw_rows,
            "期初余额",
            require_header=req_open,
            required_all_cols=("期初余额",) if req_open else (),
            required_any_cols=(("供应商编码", "供应商") if is_ap else ("结算客户编码", "结算客户", "客户编码", "客户")) if req_open else (),
        )
        for r in parsed:
            code = r.get("供应商编码" if is_ap else "结算客户编码") or r.get("客户编码") or ""
            name = r.get("供应商" if is_ap else "结算客户") or r.get("客户") or ""
            bal = to_dec(r.get("期初余额"))
            if not (code or name):
                if bal != ZERO:
                    raise ValueError(f"Non-zero opening party balance ({bal}) missing counterparty code/name in sheet {sheet_name!r}")
                continue
            odate = excel_date_to_iso(r.get("日期"), "2024-06-30")
            if bal == ZERO:
                # Preserve explicit zero rows for any existing party so reruns delete obsolete opening balances without fabricating empty other_party rows
                c = code.strip()
                n = name.strip()
                existing_match: tuple[str, str] | None = None
                if is_ap:
                    if c in sup_by_code:
                        existing_match = ("SUPPLIER", sup_by_code[c])
                    elif c in cust_by_code:
                        existing_match = ("CUSTOMER", cust_by_code[c])
                    elif c in other_party_by_code:
                        existing_match = ("OTHER_PARTY", other_party_by_code[c])
                    elif c in existing_other_by_code:
                        existing_match = ("OTHER_PARTY", existing_other_by_code[c])
                    elif n in sup_by_name:
                        existing_match = ("SUPPLIER", sup_by_name[n])
                    elif n in cust_by_name:
                        existing_match = ("CUSTOMER", cust_by_name[n])
                    elif n in existing_other_by_name:
                        existing_match = ("OTHER_PARTY", existing_other_by_name[n])
                else:
                    if c in cust_by_code:
                        existing_match = ("CUSTOMER", cust_by_code[c])
                    elif c in sup_by_code:
                        existing_match = ("SUPPLIER", sup_by_code[c])
                    elif c in other_party_by_code:
                        existing_match = ("OTHER_PARTY", other_party_by_code[c])
                    elif c in existing_other_by_code:
                        existing_match = ("OTHER_PARTY", existing_other_by_code[c])
                    elif n in cust_by_name:
                        existing_match = ("CUSTOMER", cust_by_name[n])
                    elif n in sup_by_name:
                        existing_match = ("SUPPLIER", sup_by_name[n])
                    elif n in existing_other_by_name:
                        existing_match = ("OTHER_PARTY", existing_other_by_name[n])
                if existing_match is None:
                    continue
                pkind, pid = existing_match
            else:
                pkind, pid = resolve_party(code, name, "SUPPLIER" if is_ap else "CUSTOMER")
            # Convention: net_receivable > 0 means party owes company; < 0 means company owes party.
            # In T+ 应收期初, positive = party owes us (+bal); in T+ 应付期初, positive = we owe supplier (-bal).
            delta = -bal if is_ap else bal
            prev_date, prev_val = opening_party_net.get((pkind, pid), (None, ZERO))
            if delta == ZERO:
                opening_party_net[(pkind, pid)] = (prev_date, prev_val)
            else:
                if prev_date is not None and prev_date != odate:
                    raise ValueError(
                        f"Conflicting non-zero opening dates ({prev_date} vs {odate}) for counterparty {pkind}:{code or name}"
                    )
                opening_party_net[(pkind, pid)] = (odate, prev_val + delta)

    lines.append("CREATE TEMP TABLE _tplus_opening_parties (party_kind text NOT NULL, party_id uuid NOT NULL, PRIMARY KEY (party_kind, party_id)) ON COMMIT DROP;")
    for (pkind, pid), (odate, net_val) in opening_party_net.items():
        if net_val == ZERO or odate is None:
            lines.append(
                f"DELETE FROM naijue_erp.finance_opening_party "
                f"WHERE party_kind = {sql_str(pkind)} AND party_id = {sql_party_id_expr(pkind, pid)};"
            )
            continue
        pid_expr = sql_party_id_expr(pkind, pid)
        lines.append(
            f"INSERT INTO _tplus_opening_parties (party_kind, party_id) VALUES ({sql_str(pkind)}, {pid_expr}) ON CONFLICT DO NOTHING;"
        )
        lines.append(
            f"INSERT INTO naijue_erp.finance_opening_party (party_kind, party_id, opening_date, net_receivable, note) "
            f"VALUES ({sql_str(pkind)}, {pid_expr}, {sql_str(odate)}::date, {net_val}, 'T+ 往来期初余额') "
            f"ON CONFLICT (party_kind, party_id) DO UPDATE SET opening_date = EXCLUDED.opening_date, net_receivable = EXCLUDED.net_receivable;"
        )
        stats["opening_parties"] += 1
    lines.append(
        "DELETE FROM naijue_erp.finance_opening_party op "
        "WHERE op.note = 'T+ 往来期初余额' "
        "AND NOT EXISTS (SELECT 1 FROM _tplus_opening_parties cur WHERE cur.party_kind = op.party_kind AND cur.party_id = op.party_id);"
    )

    def merge_grouped_party(
        entry: dict[str, object],
        code_key: str,
        name_key: str,
        code: str,
        name: str,
        doc_label: str,
        num: str,
    ) -> None:
        prev_code = str(entry[code_key])
        prev_name = str(entry[name_key])
        if code:
            if not prev_code:
                entry[code_key] = code
            elif prev_code != code:
                raise ValueError(f"Conflicting counterparty code ({prev_code!r} vs {code!r}) on {doc_label} {num}")
        if name:
            if not prev_name:
                entry[name_key] = name
            elif prev_name != name:
                raise ValueError(f"Conflicting counterparty name ({prev_name!r} vs {name!r}) on {doc_label} {num}")

    # 5. Purchase Orders AP Bridge (单据/进货单.xlsx)
    purchase_xlsx = os.path.join(docs_dir, "进货单.xlsx")
    if os.path.exists(purchase_xlsx):
        ps_sheets = read_xlsx_sheets(purchase_xlsx)
        ps_rows = rows_as_dicts(ps_sheets.get("进货单", []), "单据编号", require_header=True, required_all_cols=("单据编号", "含税金额"))
        if "现结" not in ps_sheets:
            raise ValueError("Missing required '现结' sheet in 进货单.xlsx")
        ps_cash_rows = rows_as_dicts(ps_sheets["现结"], "进货单单据编号", require_header=True, required_all_cols=("所属进货单单据编号", "付款金额"))
        ps_cash_by_num: dict[str, list[tuple[Decimal, str]]] = defaultdict(list)
        for cr in ps_cash_rows:
            num = cr.get("所属进货单单据编号", "").strip()
            amt = to_dec(cr.get("付款金额"))
            if not num:
                if amt != ZERO:
                    raise ValueError(f"Purchase cash settlement row with non-zero amount ({amt}) is missing parent document number")
                continue
            aid = find_account_id(cr.get("账号名称"))
            if amt != ZERO:
                if not aid:
                    raise ValueError(f"Unmatched payment account {cr.get('账号名称')!r} on purchase cash row {num}")
                ps_cash_by_num[num].append((amt, aid))

        ps_grouped: dict[str, dict[str, object]] = {}
        for r in ps_rows:
            num = r.get("单据编号", "").strip()
            amt = to_dec(r.get("含税金额"))
            if not num:
                if amt != ZERO:
                    raise ValueError(f"Purchase row with non-zero amount ({amt}) is missing document number")
                continue
            if num not in ps_grouped:
                btype = "PURCHASE_RETURN" if "退" in r.get("业务类型", "") else "PURCHASE"
                ps_grouped[num] = {
                    "date": excel_date_to_iso(r.get("单据日期")),
                    "btype": btype,
                    "sup_code": r.get("供应商编码", "").strip(),
                    "sup_name": r.get("供应商", "").strip(),
                    "wh": r.get("仓库", "").strip() or None,
                    "note": r.get("备注", "").strip() or None,
                    "payable": amt,
                }
            else:
                merge_grouped_party(
                    ps_grouped[num],
                    "sup_code",
                    "sup_name",
                    r.get("供应商编码", "").strip(),
                    r.get("供应商", "").strip(),
                    "purchase document",
                    num,
                )
                ps_grouped[num]["payable"] = Decimal(ps_grouped[num]["payable"]) + amt  # type: ignore[arg-type]

        orphan_ps_cash = sorted(set(ps_cash_by_num) - set(ps_grouped))
        if orphan_ps_cash:
            raise ValueError(f"Orphan purchase cash settlement rows without matching purchase header: {orphan_ps_cash[:5]}")
        ps_cash_docs: list[tuple[str, str, str, str, list[tuple[Decimal, str]], str | None]] = []
        ps_non_supplier_adjusts: list[tuple[str, str, str, str, Decimal, str | None, str | None]] = []
        for num, info in ps_grouped.items():
            sup_code = str(info["sup_code"])
            sup_name = str(info["sup_name"])
            if not (sup_code or sup_name):
                raise ValueError(f"Missing supplier/counterparty on purchase document {num}")
            # Always resolve exact code across ALL 3 party tables before any name fallback
            pkind, pid = resolve_party(sup_code, sup_name, "SUPPLIER")
            pid_sql = sql_party_id_expr(pkind, pid)
            ps_src = f"PS:{num}"
            # Unified party-consistency guard: never move purchase debt onto a counterparty that differs from
            # an already-edited T-{num}-CASH / T-{num}#CASH% / T-{num}-PS document.
            edited_other_party_guard = (
                f"NOT EXISTS (SELECT 1 FROM naijue_erp.finance_document d "
                f"WHERE d.origin_kind = 'TPLUS_HISTORY' AND d.version > 1 AND d.source_number = {sql_str(ps_src)} "
                f"AND (d.number = {sql_str(f'T-{num}-PS')} OR d.number = {sql_str(f'T-{num}-CASH')} OR d.number LIKE {sql_str(f'T-{num}#CASH%')}) "
                f"AND (d.party_kind IS DISTINCT FROM {sql_str(pkind)} OR d.party_id IS DISTINCT FROM {pid_sql}))"
            )
            payable = Decimal(info["payable"])  # type: ignore[arg-type]
            cash_rows = ps_cash_by_num.get(num, [])
            # Freeze BOTH the payable leg (bridge / T-{num}-PS) and ALL cash/transfer legs atomically
            # whenever any member of this purchase family (T-{num}-PS, T-{num}-CASH, T-{num}#CASH%, T-{num}-CASH-ZZ%)
            # has been edited (version > 1), so rerun never updates payable without its matching cash leg.
            edited_fallback_guard = (
                f"({edited_other_party_guard}) AND NOT EXISTS ("
                f"SELECT 1 FROM naijue_erp.finance_document d "
                f"WHERE d.origin_kind = 'TPLUS_HISTORY' AND d.version > 1 AND d.source_number = {sql_str(ps_src)} "
                f"AND (d.number = {sql_str(f'T-{num}-PS')} OR d.number = {sql_str(f'T-{num}-CASH')} "
                f"OR d.number LIKE {sql_str(f'T-{num}#CASH%')} OR d.number LIKE {sql_str(f'T-{num}-CASH-ZZ%')}))"
            )
            if pkind != "SUPPLIER":
                lines.append(
                    f"DELETE FROM naijue_erp.finance_purchase_ap_bridge WHERE number = {sql_str(num)} AND {edited_fallback_guard};"
                )
                if payable != ZERO:
                    ps_non_supplier_adjusts.append((
                        num,
                        str(info["date"]),
                        pkind,
                        pid,
                        payable,
                        info["note"] if isinstance(info["note"], str) else None,
                        edited_fallback_guard,
                    ))
                else:
                    lines.append(
                        f"DELETE FROM naijue_erp.finance_document "
                        f"WHERE number = {sql_str(f'T-{num}-PS')} AND source_number = {sql_str(ps_src)} AND origin_kind = 'TPLUS_HISTORY' "
                        f"AND doc_kind = 'PARTY_ADJUST' AND version = 1 AND {edited_fallback_guard};"
                    )
                ps_cash_docs.append((num, str(info["date"]), pkind, pid, cash_rows, edited_fallback_guard))
                stats["non_supplier_purchase_docs"] += 1
                continue
            sup_id = pid
            lines.append(
                f"DELETE FROM naijue_erp.finance_document "
                f"WHERE number = {sql_str(f'T-{num}-PS')} AND source_number = {sql_str(ps_src)} AND origin_kind = 'TPLUS_HISTORY' "
                f"AND doc_kind = 'PARTY_ADJUST' AND version = 1 AND {edited_fallback_guard};"
            )
            # Bridge holds ONLY payable_amount (cash_paid_amount = 0); ALL purchase cash settlements live in one
            # deterministic multi-account T-{num}-CASH document (order-independent, natively editable, zero split drift).
            ps_cash_docs.append((num, str(info["date"]), "SUPPLIER", sup_id, cash_rows, edited_fallback_guard))
            if payable == ZERO:
                lines.append(
                    f"DELETE FROM naijue_erp.finance_purchase_ap_bridge WHERE number = {sql_str(num)} AND {edited_fallback_guard};"
                )
                continue
            bid = det_uuid("purchase_bridge", num)
            lines.append(
                f"INSERT INTO naijue_erp.finance_purchase_ap_bridge "
                f"(id, number, business_date, business_type, supplier_id, payable_amount, cash_paid_amount, payment_account_id, warehouse_name, note, status) "
                f"SELECT {sql_str(bid)}::uuid, {sql_str(num)}, {sql_str(str(info['date']))}::date, {sql_str(str(info['btype']))}, "
                f"{sql_str(sup_id)}::uuid, {payable}, 0.00::numeric, NULL::uuid, "
                f"{sql_str(info['wh'] if isinstance(info['wh'], str) else None)}, {sql_str(info['note'] if isinstance(info['note'], str) else None)}, 'APPROVED' "
                f"WHERE {edited_fallback_guard} "
                f"ON CONFLICT (number) DO UPDATE SET business_date = EXCLUDED.business_date, business_type = EXCLUDED.business_type, "
                f"supplier_id = EXCLUDED.supplier_id, payable_amount = EXCLUDED.payable_amount, cash_paid_amount = 0.00::numeric, "
                f"payment_account_id = NULL::uuid, warehouse_name = EXCLUDED.warehouse_name, note = EXCLUDED.note;"
            )
            stats["purchase_bridge"] += 1

    # Helper to emit a TPLUS_HISTORY finance_document (only overwrites if version = 1!)
    emitted_doc_numbers: dict[str, str] = {}

    def valid_doc_ids_for_key(doc_key: str) -> tuple[str, ...]:
        primary = det_uuid("finance_doc", doc_key)
        if doc_key.startswith("TPLUS_SR:"):
            raw_num = doc_key[len("TPLUS_SR:"):]
            return (
                primary,
                det_uuid("finance_doc", f"TPLUS_SR_LOAN:{raw_num}"),
                det_uuid("finance_doc", f"TPLUS_SR_REFUND:{raw_num}"),
            )
        return (primary,)

    def is_compatible_source_number(prev_src: str | None, incoming_src: str | None) -> bool:
        if prev_src == incoming_src:
            return True
        if incoming_src and ":" in incoming_src and prev_src == incoming_src.split(":", 1)[1]:
            return True
        return False

    def claim_doc_number(number: str, doc_key: str, source_number: str | None = None) -> None:
        if number in emitted_doc_numbers:
            raise ValueError(
                f"Duplicate finance document number {number!r} claimed by {doc_key!r} "
                f"(already claimed by {emitted_doc_numbers[number]!r})"
            )
        if number in existing_doc_meta_by_number:
            prev_id, prev_src = existing_doc_meta_by_number[number]
            valid_ids = valid_doc_ids_for_key(doc_key)
            if prev_id not in valid_ids or (
                source_number is not None and not is_compatible_source_number(prev_src, source_number)
            ):
                raise ValueError(
                    f"Cross-batch document number collision on {number!r}: "
                    f"existing DB (id={prev_id}, source_number={prev_src!r}) vs "
                    f"incoming (id={valid_ids[0]}, source_number={source_number!r}, key={doc_key!r})"
                )
        emitted_doc_numbers[number] = doc_key

    def emit_finance_doc(
        *,
        doc_key: str,
        number: str,
        doc_kind: str,
        business_date: str,
        party_kind: str | None = None,
        party_id: str | None = None,
        adjust_direction: str | None = None,
        scope_kind: str | None = None,
        hall_id: str | None = None,
        from_account_id: str | None = None,
        to_account_id: str | None = None,
        total_amount: Decimal,
        discount_amount: Decimal = ZERO,
        note: str | None = None,
        source_number: str | None = None,
        source_creator: str | None = None,
        doc_lines: list[tuple[str, Decimal, str | None]] | None = None,
        settlements: list[tuple[str, Decimal]] | None = None,
        require_parent_synced_number: str | None = None,
        forbid_edited_parent_number: str | None = None,
        where_sql_guard: str | None = None,
    ) -> None:
        if total_amount <= ZERO:
            return
        claim_doc_number(number, doc_key, source_number)
        valid_ids = valid_doc_ids_for_key(doc_key)
        did = valid_ids[0]
        legacy_alias_ids = valid_ids[1:]
        incoming_doc_specs.append((number, did, legacy_alias_ids, source_number))
        values_sql = (
            f"{sql_str(did)}::uuid, {sql_str(number)}, {sql_str(doc_kind)}, {sql_str(business_date)}::date, 'APPROVED', "
            f"{sql_str(party_kind)}, {sql_party_id_expr(party_kind, party_id)}, {sql_str(adjust_direction)}, "
            f"{sql_str(scope_kind)}, {sql_str(hall_id) + '::uuid' if hall_id else 'NULL'}, "
            f"{sql_str(from_account_id) + '::uuid' if from_account_id else 'NULL'}, {sql_str(to_account_id) + '::uuid' if to_account_id else 'NULL'}, "
            f"{total_amount}, {discount_amount}, {sql_str(note)}, 'TPLUS_HISTORY', {sql_str(source_number)}, "
            f"{sql_str(source_creator)}, 'T+历史审核', 1"
        )
        predicates: list[str] = []
        if require_parent_synced_number:
            predicates.append(
                f"EXISTS (SELECT 1 FROM naijue_erp.finance_document p JOIN _tplus_inserted_docs ins ON ins.doc_id = p.id "
                f"WHERE p.number = {sql_str(require_parent_synced_number)} AND p.source_number IS NOT DISTINCT FROM {sql_str(source_number)})"
            )
        if forbid_edited_parent_number:
            predicates.append(
                f"NOT EXISTS (SELECT 1 FROM naijue_erp.finance_document p "
                f"WHERE p.number = {sql_str(forbid_edited_parent_number)} AND p.source_number IS NOT DISTINCT FROM {sql_str(source_number)} AND p.version > 1)"
            )
        if where_sql_guard:
            predicates.append(f"({where_sql_guard})")
        src_clause = f"SELECT {values_sql} WHERE {' AND '.join(predicates)}" if predicates else f"VALUES ({values_sql})"
        id_match_sql = (
            f"naijue_erp.finance_document.id = ANY(ARRAY[{', '.join(sql_str(vid) for vid in valid_ids)}]::uuid[])"
            if legacy_alias_ids
            else "naijue_erp.finance_document.id = EXCLUDED.id"
        )
        lines.append(
            f"WITH synced AS ("
            f"INSERT INTO naijue_erp.finance_document ("
            f"id, number, doc_kind, business_date, status, party_kind, party_id, adjust_direction, "
            f"scope_kind, hall_id, from_account_id, to_account_id, total_amount, discount_amount, "
            f"note, origin_kind, source_number, source_creator_name, source_approver_name, version"
            f") {src_clause} "
            f"ON CONFLICT (number) DO UPDATE SET "
            f"doc_kind = EXCLUDED.doc_kind, business_date = EXCLUDED.business_date, "
            f"party_kind = EXCLUDED.party_kind, party_id = EXCLUDED.party_id, adjust_direction = EXCLUDED.adjust_direction, "
            f"scope_kind = EXCLUDED.scope_kind, hall_id = EXCLUDED.hall_id, "
            f"from_account_id = EXCLUDED.from_account_id, to_account_id = EXCLUDED.to_account_id, "
            f"total_amount = EXCLUDED.total_amount, discount_amount = EXCLUDED.discount_amount, note = EXCLUDED.note "
            f"WHERE naijue_erp.finance_document.origin_kind = 'TPLUS_HISTORY' AND naijue_erp.finance_document.version = 1 "
            f"AND {id_match_sql} "
            f"AND naijue_erp.finance_document.source_number IS NOT DISTINCT FROM EXCLUDED.source_number "
            f"RETURNING id"
            f") INSERT INTO _tplus_inserted_docs (doc_id) SELECT id FROM synced ON CONFLICT (doc_id) DO NOTHING;"
        )
        lines.append(
            f"DELETE FROM naijue_erp.finance_document_line l USING naijue_erp.finance_document d, _tplus_inserted_docs ins "
            f"WHERE l.document_id = d.id AND ins.doc_id = d.id AND d.number = {sql_str(number)};"
        )
        lines.append(
            f"DELETE FROM naijue_erp.finance_document_settlement s USING naijue_erp.finance_document d, _tplus_inserted_docs ins "
            f"WHERE s.document_id = d.id AND ins.doc_id = d.id AND d.number = {sql_str(number)};"
        )
        if doc_lines:
            for idx, (cat_id, amt, purpose) in enumerate(doc_lines, start=1):
                if amt <= ZERO:
                    continue
                lid = det_uuid("finance_doc_line", f"{doc_key}:{idx}")
                cat_key = cat_key_by_id.get(cat_id)
                if cat_key:
                    ckind, ccode = cat_key
                    lines.append(
                        f"INSERT INTO naijue_erp.finance_document_line (id, document_id, line_no, category_id, amount, purpose) "
                        f"SELECT {sql_str(lid)}::uuid, d.id, {idx}, fc.id, {amt}, {sql_str(purpose)} "
                        f"FROM naijue_erp.finance_document d "
                        f"JOIN _tplus_inserted_docs ins ON ins.doc_id = d.id "
                        f"JOIN naijue_erp.finance_category fc ON fc.kind = {sql_str(ckind)} AND fc.code = {sql_str(ccode)} "
                        f"WHERE d.number = {sql_str(number)} "
                        f"ON CONFLICT (document_id, line_no) DO NOTHING;"
                    )
                else:
                    lines.append(
                        f"INSERT INTO naijue_erp.finance_document_line (id, document_id, line_no, category_id, amount, purpose) "
                        f"SELECT {sql_str(lid)}::uuid, d.id, {idx}, {sql_str(cat_id)}::uuid, {amt}, {sql_str(purpose)} "
                        f"FROM naijue_erp.finance_document d "
                        f"JOIN _tplus_inserted_docs ins ON ins.doc_id = d.id "
                        f"WHERE d.number = {sql_str(number)} "
                        f"ON CONFLICT (document_id, line_no) DO NOTHING;"
                    )
        if settlements:
            for idx, (acc_id, amt) in enumerate(settlements, start=1):
                if amt <= ZERO:
                    continue
                sid = det_uuid("finance_doc_settlement", f"{doc_key}:{idx}")
                lines.append(
                    f"INSERT INTO naijue_erp.finance_document_settlement (id, document_id, line_no, payment_account_id, payment_method_id, amount) "
                    f"SELECT {sql_str(sid)}::uuid, d.id, {idx}, pa.id, pa.payment_method_id, {amt} "
                    f"FROM naijue_erp.finance_document d "
                    f"JOIN _tplus_inserted_docs ins ON ins.doc_id = d.id "
                    f"JOIN naijue_erp.payment_account pa ON pa.id = {sql_str(acc_id)}::uuid "
                    f"WHERE d.number = {sql_str(number)} "
                    f"ON CONFLICT (document_id, line_no) DO NOTHING;"
                )
        stats[f"doc_{doc_kind}"] += 1

    def no_edited_standalone_companion_guard(num: str, src_num: str) -> str:
        # If an operator edited any standalone T-{num}-ZZ% / -EX / -IN / -ZIN companion (version > 1),
        # freeze the entire T-{num} family on rerun so corrected exports cannot insert a new parent T-{num}
        # or sibling documents that double-count cash or counterparty balances.
        return (
            f"NOT EXISTS (SELECT 1 FROM naijue_erp.finance_document z "
            f"WHERE z.origin_kind = 'TPLUS_HISTORY' AND z.version > 1 "
            f"AND z.source_number = {sql_str(src_num)} AND ("
            f"z.number LIKE {sql_str(f'T-{num}-ZZ%')} "
            f"OR z.number IN ({sql_str(f'T-{num}-EX')}, {sql_str(f'T-{num}-IN')}, {sql_str(f'T-{num}-ZIN')})))"
        )

    def cleanup_stale_zz(num: str, keep_count: int, xfer_prefix: str, src_num: str) -> None:
        # Delete ONLY untouched version = 1 transfers whose deterministic UUID proves they came from
        # this exact source family (never deleting same-numbered transfers from another source table).
        zz_prefix = f"T-{num}-ZZ"
        stale_ids: list[str] = []
        for existing_num, prev_id in existing_doc_meta_by_source.get(src_num, ()):
            if existing_num.startswith(zz_prefix):
                suffix = existing_num[len(zz_prefix):]
                if suffix.isdigit() and int(suffix) > keep_count:
                    if prev_id == det_uuid("finance_doc", f"{xfer_prefix}:{num}:{int(suffix)}"):
                        stale_ids.append(prev_id)
        if not stale_ids:
            return
        parent_guard = (
            f"NOT EXISTS (SELECT 1 FROM naijue_erp.finance_document p "
            f"WHERE p.number = {sql_str(f'T-{num}')} AND p.source_number = {sql_str(src_num)} AND p.version > 1)"
            f" AND ({no_edited_standalone_companion_guard(num, src_num)})"
        )
        id_arr = ", ".join(sql_str(cid) for cid in sorted(set(stale_ids)))
        lines.append(
            f"DELETE FROM naijue_erp.finance_document "
            f"WHERE origin_kind = 'TPLUS_HISTORY' AND doc_kind = 'ACCOUNT_TRANSFER' AND version = 1 "
            f"AND source_number = {sql_str(src_num)} AND id = ANY(ARRAY[{id_arr}]::uuid[]) AND ({parent_guard});"
        )

    # Emit non-supplier purchase adjustments and consolidated multi-account purchase cash settlements
    for pnum, pdate, pkind, pid, payable_amt, pnote, ps_guard in (ps_non_supplier_adjusts if os.path.exists(purchase_xlsx) else []):
        emit_finance_doc(
            doc_key=f"TPLUS_PS_NS:{pnum}",
            number=f"T-{pnum}-PS",
            doc_kind="PARTY_ADJUST",
            business_date=pdate,
            party_kind=pkind,
            party_id=pid,
            adjust_direction="PAYABLE_UP" if payable_amt > ZERO else "PAYABLE_DOWN",
            total_amount=abs(payable_amt),
            note=f"[原T+非供应商进货单挂账] {pnote or pnum}",
            source_number=f"PS:{pnum}",
            where_sql_guard=ps_guard,
        )
    for pnum, pdate, pkind, pid, cash_rows, sql_guard in (ps_cash_docs if os.path.exists(purchase_xlsx) else []):
        ps_src = f"PS:{pnum}"
        # Guard against any edited legacy T-{pnum}#CASH% or standalone T-{pnum}-CASH-ZZ% transfer (version > 1)
        no_edited_legacy_cash = (
            f"NOT EXISTS (SELECT 1 FROM naijue_erp.finance_document d "
            f"WHERE d.origin_kind = 'TPLUS_HISTORY' AND d.version > 1 AND d.source_number = {sql_str(ps_src)} "
            f"AND (d.number LIKE {sql_str(f'T-{pnum}#CASH%')} OR d.number LIKE {sql_str(f'T-{pnum}-CASH-ZZ%')}))"
        )
        cash_emit_guard = f"({sql_guard}) AND ({no_edited_legacy_cash})" if sql_guard else no_edited_legacy_cash
        # Clean up any untouched version = 1 legacy split T-{pnum}#CASH% rows when safe to consolidate
        lines.append(
            f"DELETE FROM naijue_erp.finance_document "
            f"WHERE origin_kind = 'TPLUS_HISTORY' AND version = 1 AND source_number = {sql_str(ps_src)} "
            f"AND number LIKE {sql_str(f'T-{pnum}#CASH%')} AND ({cash_emit_guard});"
        )
        acc_net: dict[str, Decimal] = {}
        for c_amt, c_acc in cash_rows:
            if c_amt != ZERO:
                acc_net[c_acc] = acc_net.get(c_acc, ZERO) + c_amt
        pos_list = sorted([[aid, v] for aid, v in acc_net.items() if v > ZERO], key=lambda x: (x[1], x[0]), reverse=True)
        neg_list = sorted([[aid, -v] for aid, v in acc_net.items() if v < ZERO], key=lambda x: (x[1], x[0]), reverse=True)
        t_idx = 0
        cash_doc_num = f"T-{pnum}-CASH"
        cash_parent_guard = (
            f"NOT EXISTS (SELECT 1 FROM naijue_erp.finance_document p WHERE p.number = {sql_str(cash_doc_num)} AND p.source_number = {sql_str(ps_src)} AND p.version > 1)"
            f" AND ({cash_emit_guard})"
        )
        for n_item in neg_list:
            n_rem = Decimal(n_item[1])
            for p_item in pos_list:
                if n_rem <= ZERO:
                    break
                p_rem = Decimal(p_item[1])
                if p_rem <= ZERO:
                    continue
                take = min(p_rem, n_rem)
                p_item[1] = p_rem - take
                n_rem = n_rem - take
                t_idx += 1
                emit_finance_doc(
                    doc_key=f"TPLUS_PS_XFER:{pnum}:{t_idx}",
                    number=f"{cash_doc_num}-ZZ{t_idx}",
                    doc_kind="ACCOUNT_TRANSFER",
                    business_date=pdate,
                    from_account_id=str(p_item[0]),
                    to_account_id=str(n_item[0]),
                    total_amount=take,
                    note=f"[原T+进货单现结跨户调账] {pnum}",
                    source_number=ps_src,
                    where_sql_guard=cash_parent_guard,
                )
            n_item[1] = n_rem
        if t_idx <= 0:
            lines.append(
                f"DELETE FROM naijue_erp.finance_document "
                f"WHERE origin_kind = 'TPLUS_HISTORY' AND doc_kind = 'ACCOUNT_TRANSFER' AND version = 1 "
                f"AND source_number = {sql_str(ps_src)} AND number LIKE {sql_str(f'{cash_doc_num}-ZZ%')} AND ({cash_parent_guard});"
            )
        else:
            kept = ", ".join(sql_str(f"{cash_doc_num}-ZZ{i}") for i in range(1, t_idx + 1))
            lines.append(
                f"DELETE FROM naijue_erp.finance_document "
                f"WHERE origin_kind = 'TPLUS_HISTORY' AND doc_kind = 'ACCOUNT_TRANSFER' AND version = 1 "
                f"AND source_number = {sql_str(ps_src)} AND number LIKE {sql_str(f'{cash_doc_num}-ZZ%')} "
                f"AND number NOT IN ({kept}) AND ({cash_parent_guard});"
            )
        pos_settlements = [(str(aid), Decimal(rem)) for aid, rem in pos_list if Decimal(rem) > ZERO]
        neg_settlements = [(str(aid), Decimal(rem)) for aid, rem in neg_list if Decimal(rem) > ZERO]
        net_cash = sum((a for _, a in pos_settlements), ZERO) - sum((a for _, a in neg_settlements), ZERO)
        if net_cash > ZERO:
            emit_finance_doc(
                doc_key=f"TPLUS_PS_CASH:{pnum}",
                number=cash_doc_num,
                doc_kind="PAYMENT",
                business_date=pdate,
                party_kind=pkind,
                party_id=pid,
                total_amount=net_cash,
                note=f"T+ 进货单现结付款 ({pnum})",
                source_number=ps_src,
                settlements=pos_settlements,
                where_sql_guard=cash_emit_guard,
            )
        elif net_cash < ZERO:
            emit_finance_doc(
                doc_key=f"TPLUS_PS_CASH:{pnum}",
                number=cash_doc_num,
                doc_kind="RECEIPT",
                business_date=pdate,
                party_kind=pkind,
                party_id=pid,
                total_amount=-net_cash,
                note=f"T+ 采购退货现结退款 ({pnum})",
                source_number=ps_src,
                settlements=neg_settlements,
                where_sql_guard=cash_emit_guard,
            )
        else:
            lines.append(
                f"DELETE FROM naijue_erp.finance_document "
                f"WHERE number = {sql_str(cash_doc_num)} AND source_number = {sql_str(ps_src)} AND origin_kind = 'TPLUS_HISTORY' AND version = 1 AND ({cash_emit_guard});"
            )

    # 6. Expenses (单据/费用单.xlsx: 费用单 + 现结)
    # Never heuristically merge separate 付款单 into 费用单: keep every original 费用单 and 付款单 traceable on its own date.
    be_path = os.path.join(docs_dir, "费用单.xlsx")
    if os.path.exists(be_path):
        be_sheets = read_xlsx_sheets(be_path)
        be_rows = rows_as_dicts(be_sheets.get("费用单", []), "单据编号", require_header=True, required_all_cols=("单据编号",), required_any_cols=("含税金额", "金额"))
        if "现结" not in be_sheets:
            raise ValueError("Missing required '现结' sheet in 费用单.xlsx")
        be_cash_rows = rows_as_dicts(be_sheets["现结"], "费用单单据编号", require_header=True, required_all_cols=("所属费用单单据编号", "付款金额"))
        be_cash_by_num: dict[str, list[tuple[str, Decimal]]] = defaultdict(list)
        for cr in be_cash_rows:
            num = cr.get("所属费用单单据编号", "").strip()
            amt = to_dec(cr.get("付款金额"))
            if not num:
                if amt != ZERO:
                    raise ValueError(f"Expense cash settlement row with non-zero amount ({amt}) is missing parent document number")
                continue
            aid = find_account_id(cr.get("账号名称"))
            if amt != ZERO:
                if not aid:
                    raise ValueError(f"Unmatched payment account {cr.get('账号名称')!r} on expense cash row {num}")
                be_cash_by_num[num].append((aid, amt))

        be_grouped: dict[str, dict[str, object]] = {}
        for r in be_rows:
            num = r.get("单据编号", "").strip()
            amt = to_dec(r.get("含税金额") or r.get("金额"))
            if not num:
                if amt != ZERO:
                    raise ValueError(f"Expense row with non-zero amount ({amt}) is missing document number")
                continue
            cat_code = r.get("费用编码", "").strip()
            cat_id = cat_id_by_key.get(("EXPENSE", cat_code))
            purpose = r.get("用途", "").strip() or None
            if num not in be_grouped:
                dept_code = r.get("部门编码", "").strip()
                dept_name = r.get("部门", "").strip()
                hid = find_hall_id(dept_code, dept_name)
                be_grouped[num] = {
                    "date": excel_date_to_iso(r.get("单据日期")),
                    "party_code": r.get("往来单位编码", "").strip(),
                    "party_name": r.get("往来单位", "").strip(),
                    "dept_code": dept_code,
                    "scope_kind": "HALL" if hid else "HQ",
                    "hall_id": hid,
                    "note": r.get("备注", "").strip() or None,
                    "creator": r.get("业务员", "").strip() or None,
                    "raw_lines": [],
                }
            else:
                merge_grouped_party(
                    be_grouped[num],
                    "party_code",
                    "party_name",
                    r.get("往来单位编码", "").strip(),
                    r.get("往来单位", "").strip(),
                    "expense document",
                    num,
                )
            if amt != ZERO:
                if not cat_id:
                    raise ValueError(f"Unmatched expense category code {cat_code!r} on expense document {num}")
                be_grouped[num]["raw_lines"].append((cat_id, amt, purpose))  # type: ignore[union-attr]

        def net_same_sign_category_lines(
            doc_num: str,
            raw_items: list[tuple[str, Decimal, str | None]],
        ) -> tuple[Decimal, list[tuple[str, Decimal, str | None]]]:
            # Net identical categories first. Fail closed if a single bill mixes positive-net and negative-net
            # categories so we never silently deduct one expense/income category from another.
            by_cat: dict[str, tuple[Decimal, str | None]] = {}
            for cid, amt, purp in raw_items:
                prev_a, prev_p = by_cat.get(cid, (ZERO, None))
                by_cat[cid] = (prev_a + amt, prev_p or purp)
            pos = [(cid, amt, purp) for cid, (amt, purp) in by_cat.items() if amt > ZERO]
            neg = [(cid, -amt, purp) for cid, (amt, purp) in by_cat.items() if amt < ZERO]
            if pos and neg:
                raise ValueError(
                    f"Unsupported cross-category negative offset on document {doc_num}: "
                    "cannot silently reduce one category using another category's negative line"
                )
            if pos:
                return sum((a for _, a, _ in pos), ZERO), pos
            if neg:
                return -sum((a for _, a, _ in neg), ZERO), neg
            return ZERO, []

        orphan_be_cash = sorted(set(be_cash_by_num) - set(be_grouped))
        if orphan_be_cash:
            raise ValueError(f"Orphan expense cash settlement rows without matching expense header: {orphan_be_cash[:5]}")
        for num, info in be_grouped.items():
            src_num = f"BE:{num}"
            companion_guard = no_edited_standalone_companion_guard(num, src_num)
            net_bill, cat_lines = net_same_sign_category_lines(num, info["raw_lines"])  # type: ignore[arg-type]
            raw_cash = be_cash_by_num.get(num, [])
            acc_net: dict[str, Decimal] = {}
            for aid, a in raw_cash:
                acc_net[aid] = acc_net.get(aid, ZERO) + a
            pcode = str(info["party_code"])
            pname = str(info["party_name"])

            if net_bill == ZERO:
                # Emit any cross-account transfer on a zero-net expense bill
                pos_c = sorted([[aid, v] for aid, v in acc_net.items() if v > ZERO], key=lambda x: x[1], reverse=True)
                neg_c = sorted([[aid, -v] for aid, v in acc_net.items() if v < ZERO], key=lambda x: x[1], reverse=True)
                t_idx = 0
                for n_item in neg_c:
                    n_rem = Decimal(n_item[1])
                    for p_item in pos_c:
                        if n_rem <= ZERO:
                            break
                        p_rem = Decimal(p_item[1])
                        if p_rem <= ZERO:
                            continue
                        take = min(p_rem, n_rem)
                        p_item[1] = p_rem - take
                        n_rem = n_rem - take
                        t_idx += 1
                        emit_finance_doc(
                            doc_key=f"TPLUS_BE_XFER:{num}:{t_idx}",
                            number=f"T-{num}-ZZ{t_idx}",
                            doc_kind="ACCOUNT_TRANSFER",
                            business_date=str(info["date"]),
                            from_account_id=str(p_item[0]),
                            to_account_id=str(n_item[0]),
                            total_amount=take,
                            note=f"[原T+零净额费用单跨户调账] {num}",
                            source_number=src_num,
                            source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                            forbid_edited_parent_number=f"T-{num}",
                            where_sql_guard=companion_guard,
                        )
                    n_item[1] = n_rem
                cleanup_stale_zz(num, t_idx, "TPLUS_BE_XFER", src_num)
                rem_pos = sum((Decimal(item[1]) for item in pos_c if Decimal(item[1]) > ZERO), ZERO)
                rem_neg = sum((Decimal(item[1]) for item in neg_c if Decimal(item[1]) > ZERO), ZERO)
                if rem_pos > ZERO or rem_neg > ZERO:
                    raise ValueError(
                        f"Unsupported unmatched cash movement (outflow={rem_pos}, inflow={rem_neg}) "
                        f"on zero-net expense document {num}"
                    )
                claim_doc_number(f"T-{num}", f"TPLUS_BE:{num}", src_num)
                for stale_sfx in ("", "-AP", "-RF"):
                    lines.append(
                        f"DELETE FROM naijue_erp.finance_document "
                        f"WHERE number = {sql_str(f'T-{num}{stale_sfx}')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' AND version = 1 "
                        f"AND ({companion_guard});"
                    )
                continue

            if net_bill < ZERO:
                # Pure red-ink expense refund (e.g. 退装修押金 / 银行手续费返还 / 商场扣款退回):
                # cash flows INTO the account (acc_net < 0 -> inflow = -v), recorded as OTHER_INCOME so bank balances stay exact.
                abs_bill = -net_bill
                inflow_list = sorted([[aid, -v] for aid, v in acc_net.items() if v < ZERO], key=lambda x: x[1], reverse=True)
                outflow_list = sorted([[aid, v] for aid, v in acc_net.items() if v > ZERO], key=lambda x: x[1], reverse=True)
                t_idx = 0
                for o_item in outflow_list:
                    o_rem = Decimal(o_item[1])
                    for i_item in inflow_list:
                        if o_rem <= ZERO:
                            break
                        i_rem = Decimal(i_item[1])
                        if i_rem <= ZERO:
                            continue
                        take = min(i_rem, o_rem)
                        i_item[1] = i_rem - take
                        o_rem = o_rem - take
                        t_idx += 1
                        emit_finance_doc(
                            doc_key=f"TPLUS_BE_XFER:{num}:{t_idx}",
                            number=f"T-{num}-ZZ{t_idx}",
                            doc_kind="ACCOUNT_TRANSFER",
                            business_date=str(info["date"]),
                            from_account_id=str(o_item[0]),
                            to_account_id=str(i_item[0]),
                            total_amount=take,
                            note=f"[原T+红字费用单跨户调账] {num}",
                            source_number=src_num,
                            source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                            forbid_edited_parent_number=f"T-{num}",
                            where_sql_guard=companion_guard,
                        )
                    if o_rem > ZERO:
                        raise ValueError(f"Unsupported net cash outflow ({o_rem}) on red-ink expense refund {num}")
                cleanup_stale_zz(num, t_idx, "TPLUS_BE_XFER", src_num)
                refund_settlements = [(str(aid), Decimal(rem)) for aid, rem in inflow_list if Decimal(rem) > ZERO]
                refund_cash_sum = sum((a for _, a in refund_settlements), ZERO)
                if refund_cash_sum > abs_bill:
                    raise ValueError(
                        f"Red-ink expense refund cash ({refund_cash_sum}) exceeds bill total ({abs_bill}) on {num}"
                    )
                if not default_inc_cat:
                    raise ValueError(f"Missing income category to record red-ink expense refund {num}")
                emit_finance_doc(
                    doc_key=f"TPLUS_BE:{num}",
                    number=f"T-{num}",
                    doc_kind="OTHER_INCOME",
                    business_date=str(info["date"]),
                    total_amount=abs_bill,
                    note=f"[原T+费用退回] {info['note'] or num}",
                    source_number=src_num,
                    source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                    doc_lines=[(default_inc_cat, abs_bill, f"原费用单退回 {num}")],
                    settlements=refund_settlements,
                    where_sql_guard=companion_guard,
                )
                unreceived = abs_bill - refund_cash_sum
                if unreceived > ZERO:
                    if not (pcode or pname):
                        raise ValueError(
                            f"Unreceived red-ink expense refund ({unreceived}) on document {num} is missing counterparty"
                        )
                    pkind, pid = resolve_party(pcode, pname, "SUPPLIER")
                    emit_finance_doc(
                        doc_key=f"TPLUS_BE_AP:{num}",
                        number=f"T-{num}-AP",
                        doc_kind="PARTY_ADJUST",
                        business_date=str(info["date"]),
                        party_kind=pkind,
                        party_id=pid,
                        adjust_direction="RECEIVABLE_UP",
                        total_amount=unreceived,
                        note=f"[原T+红字费用单未退挂账] {info['note'] or num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        require_parent_synced_number=f"T-{num}",
                    )
                else:
                    lines.append(
                        f"DELETE FROM naijue_erp.finance_document "
                        f"WHERE number = {sql_str(f'T-{num}-AP')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' "
                        f"AND doc_kind = 'PARTY_ADJUST' AND version = 1 AND ({companion_guard});"
                    )
                lines.append(
                    f"DELETE FROM naijue_erp.finance_document "
                    f"WHERE number = {sql_str(f'T-{num}-RF')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' "
                    f"AND doc_kind = 'RECEIPT' AND version = 1 AND ({companion_guard});"
                )
                continue

            total = net_bill
            # Positive expense: positive acc_net is outflow, negative acc_net is cash refund inflow
            out_list = sorted([[aid, v] for aid, v in acc_net.items() if v > ZERO], key=lambda x: x[1], reverse=True)
            in_list = sorted([[aid, -v] for aid, v in acc_net.items() if v < ZERO], key=lambda x: x[1], reverse=True)
            t_idx = 0
            extra_inflows: list[tuple[str, Decimal]] = []
            for i_item in in_list:
                i_rem = Decimal(i_item[1])
                for o_item in out_list:
                    if i_rem <= ZERO:
                        break
                    o_rem = Decimal(o_item[1])
                    if o_rem <= ZERO:
                        continue
                    take = min(o_rem, i_rem)
                    o_item[1] = o_rem - take
                    i_rem = i_rem - take
                    t_idx += 1
                    emit_finance_doc(
                        doc_key=f"TPLUS_BE_XFER:{num}:{t_idx}",
                        number=f"T-{num}-ZZ{t_idx}",
                        doc_kind="ACCOUNT_TRANSFER",
                        business_date=str(info["date"]),
                        from_account_id=str(o_item[0]),
                        to_account_id=str(i_item[0]),
                        total_amount=take,
                        note=f"[原T+费用单跨户调账] {num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        forbid_edited_parent_number=f"T-{num}",
                        where_sql_guard=companion_guard,
                    )
                if i_rem > ZERO:
                    extra_inflows.append((str(i_item[0]), i_rem))
            cleanup_stale_zz(num, t_idx, "TPLUS_BE_XFER", src_num)
            settlements = [(str(aid), Decimal(rem)) for aid, rem in out_list if Decimal(rem) > ZERO]
            # Never fabricate or overwrite cash settlements on partially paid or unpaid expenses
            settle_sum = sum((a for _, a in settlements), ZERO)
            if settle_sum > total:
                raise ValueError(f"Expense cash settlement ({settle_sum}) exceeds bill total ({total}) on {num}")

            emit_finance_doc(
                doc_key=f"TPLUS_BE:{num}",
                number=f"T-{num}",
                doc_kind="EXPENSE",
                business_date=str(info["date"]),
                scope_kind=str(info["scope_kind"]),
                hall_id=info["hall_id"] if isinstance(info["hall_id"], str) else None,
                total_amount=total,
                note=info["note"] if isinstance(info["note"], str) else None,
                source_number=src_num,
                source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                doc_lines=cat_lines,
                settlements=settlements,
                where_sql_guard=companion_guard,
            )
            if extra_inflows:
                inflow_tot = sum((a for _, a in extra_inflows), ZERO)
                if pcode or pname:
                    pkind, pid = resolve_party(pcode, pname, "SUPPLIER")
                    emit_finance_doc(
                        doc_key=f"TPLUS_BE_RF:{num}",
                        number=f"T-{num}-RF",
                        doc_kind="RECEIPT",
                        business_date=str(info["date"]),
                        party_kind=pkind,
                        party_id=pid,
                        total_amount=inflow_tot,
                        note=f"[原T+费用单负数现结退款] {info['note'] or num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        settlements=extra_inflows,
                        require_parent_synced_number=f"T-{num}",
                    )
                else:
                    raise ValueError(
                        f"Unsupported net cash inflow ({inflow_tot}) on positive expense document {num} without counterparty"
                    )
            else:
                lines.append(
                    f"DELETE FROM naijue_erp.finance_document "
                    f"WHERE number = {sql_str(f'T-{num}-RF')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' "
                    f"AND doc_kind = 'RECEIPT' AND version = 1 AND ({companion_guard});"
                )
            # If the expense has an unpaid remainder, require a counterparty and record AP via PARTY_ADJUST
            unpaid = total - settle_sum
            if unpaid > ZERO:
                if not (pcode or pname):
                    raise ValueError(
                        f"Unpaid expense remainder ({unpaid}) on document {num} is missing counterparty"
                    )
                pkind, pid = resolve_party(pcode, pname, "SUPPLIER")
                emit_finance_doc(
                    doc_key=f"TPLUS_BE_AP:{num}",
                    number=f"T-{num}-AP",
                    doc_kind="PARTY_ADJUST",
                    business_date=str(info["date"]),
                    party_kind=pkind,
                    party_id=pid,
                    adjust_direction="PAYABLE_UP",
                    total_amount=unpaid,
                    note=f"[原T+费用单未付挂账] {info['note'] or num}",
                    source_number=src_num,
                    source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                    require_parent_synced_number=f"T-{num}",
                )
            else:
                lines.append(
                    f"DELETE FROM naijue_erp.finance_document "
                    f"WHERE number = {sql_str(f'T-{num}-AP')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' "
                    f"AND doc_kind = 'PARTY_ADJUST' AND version = 1 AND ({companion_guard});"
                )

    # 7. Payments (单据/付款单.xlsx) — preserve positive payments, red-ink supplier refunds, mixed-account nets, and signed discounts
    fk_path = os.path.join(docs_dir, "付款单.xlsx")
    if os.path.exists(fk_path):
        fk_rows = rows_as_dicts(next(iter(read_xlsx_sheets(fk_path).values())), "单据编号", require_header=True, required_all_cols=("单据编号", "付款金额"))
        fk_grouped: dict[str, dict[str, object]] = {}
        for r in fk_rows:
            num = r.get("单据编号", "").strip()
            amt = to_dec(r.get("付款金额"))
            disc = to_dec(r.get("折让"))
            if not num:
                if amt != ZERO or disc != ZERO:
                    raise ValueError(f"Payment row with non-zero amount/discount ({amt}/{disc}) is missing document number")
                continue
            sup_code = r.get("供应商编码", "").strip()
            sup_name = r.get("供应商", "").strip()
            acc_id = find_account_id(r.get("账号名称"))
            if num not in fk_grouped:
                fk_grouped[num] = {
                    "date": excel_date_to_iso(r.get("单据日期")),
                    "sup_code": sup_code,
                    "sup_name": sup_name,
                    "discount": disc,
                    "note": r.get("备注", "").strip() or None,
                    "creator": r.get("业务员", "").strip() or None,
                    "settlements": [],
                    "has_unmatched_account": False,
                }
            else:
                merge_grouped_party(fk_grouped[num], "sup_code", "sup_name", sup_code, sup_name, "payment document", num)
                if disc != ZERO:
                    prev_disc = Decimal(fk_grouped[num]["discount"])  # type: ignore[arg-type]
                    if prev_disc == ZERO:
                        fk_grouped[num]["discount"] = disc
                    elif prev_disc != disc:
                        raise ValueError(f"Conflicting discount amounts ({prev_disc} vs {disc}) on payment document {num}")
            if amt != ZERO:
                if acc_id:
                    fk_grouped[num]["settlements"].append((acc_id, amt))  # type: ignore[union-attr]
                else:
                    fk_grouped[num]["has_unmatched_account"] = True

        for num, info in fk_grouped.items():
            src_num = f"FK:{num}"
            companion_guard = no_edited_standalone_companion_guard(num, src_num)
            if info["has_unmatched_account"]:
                raise ValueError(f"Unmatched payment account on payment document {num}; aborting to avoid stale ledger rows")
            raw_settlements: list[tuple[str, Decimal]] = info["settlements"]  # type: ignore[assignment]
            acc_net: dict[str, Decimal] = {}
            for aid, a in raw_settlements:
                acc_net[aid] = acc_net.get(aid, ZERO) + a
            pos_list = sorted([[aid, v] for aid, v in acc_net.items() if v > ZERO], key=lambda x: x[1], reverse=True)
            neg_list = sorted([[aid, -v] for aid, v in acc_net.items() if v < ZERO], key=lambda x: x[1], reverse=True)
            t_idx = 0
            for n_item in neg_list:
                n_rem = Decimal(n_item[1])
                for p_item in pos_list:
                    if n_rem <= ZERO:
                        break
                    p_rem = Decimal(p_item[1])
                    if p_rem <= ZERO:
                        continue
                    take = min(p_rem, n_rem)
                    p_item[1] = p_rem - take
                    n_rem = n_rem - take
                    t_idx += 1
                    emit_finance_doc(
                        doc_key=f"TPLUS_FK_XFER:{num}:{t_idx}",
                        number=f"T-{num}-ZZ{t_idx}",
                        doc_kind="ACCOUNT_TRANSFER",
                        business_date=str(info["date"]),
                        from_account_id=str(p_item[0]),
                        to_account_id=str(n_item[0]),
                        total_amount=take,
                        note=f"[原T+付款单跨户结算调账] {num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        forbid_edited_parent_number=f"T-{num}",
                        where_sql_guard=companion_guard,
                    )
                n_item[1] = n_rem
            cleanup_stale_zz(num, t_idx, "TPLUS_FK_XFER", src_num)

            pos_settlements = [(str(aid), Decimal(rem)) for aid, rem in pos_list if Decimal(rem) > ZERO]
            neg_settlements = [(str(aid), Decimal(rem)) for aid, rem in neg_list if Decimal(rem) > ZERO]
            net_cash = sum((a for _, a in pos_settlements), ZERO) - sum((a for _, a in neg_settlements), ZERO)
            disc = Decimal(info["discount"])  # type: ignore[arg-type]
            pkind, pid = (
                resolve_party(str(info["sup_code"]), str(info["sup_name"]), "SUPPLIER")
                if (net_cash != ZERO or disc != ZERO)
                else ("", "")
            )
            base_note = info["note"] if isinstance(info["note"], str) else None

            if net_cash > ZERO:
                emit_finance_doc(
                    doc_key=f"TPLUS_FK:{num}",
                    number=f"T-{num}",
                    doc_kind="PAYMENT",
                    business_date=str(info["date"]),
                    party_kind=pkind,
                    party_id=pid,
                    total_amount=net_cash,
                    discount_amount=disc if disc > ZERO else ZERO,
                    note=base_note,
                    source_number=src_num,
                    source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                    settlements=pos_settlements,
                    where_sql_guard=companion_guard,
                )
                if disc < ZERO:
                    emit_finance_doc(
                        doc_key=f"TPLUS_FK_DR:{num}",
                        number=f"T-{num}-DR",
                        doc_kind="PARTY_ADJUST",
                        business_date=str(info["date"]),
                        party_kind=pkind,
                        party_id=pid,
                        adjust_direction="PAYABLE_UP",
                        total_amount=-disc,
                        note=f"[原T+付款单负折让调账] {base_note or num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        require_parent_synced_number=f"T-{num}",
                    )
                else:
                    lines.append(
                        f"DELETE FROM naijue_erp.finance_document "
                        f"WHERE number = {sql_str(f'T-{num}-DR')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' "
                        f"AND doc_kind = 'PARTY_ADJUST' AND version = 1 AND ({companion_guard});"
                    )
            elif net_cash < ZERO:
                emit_finance_doc(
                    doc_key=f"TPLUS_FK:{num}",
                    number=f"T-{num}",
                    doc_kind="RECEIPT",
                    business_date=str(info["date"]),
                    party_kind=pkind,
                    party_id=pid,
                    total_amount=-net_cash,
                    discount_amount=-disc if disc < ZERO else ZERO,
                    note=f"[原T+红字付款单退款] {base_note or num}",
                    source_number=src_num,
                    source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                    settlements=neg_settlements,
                    where_sql_guard=companion_guard,
                )
                if disc > ZERO:
                    emit_finance_doc(
                        doc_key=f"TPLUS_FK_DR:{num}",
                        number=f"T-{num}-DR",
                        doc_kind="PARTY_ADJUST",
                        business_date=str(info["date"]),
                        party_kind=pkind,
                        party_id=pid,
                        adjust_direction="PAYABLE_DOWN",
                        total_amount=disc,
                        note=f"[原T+红字付款单折让调账] {base_note or num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        require_parent_synced_number=f"T-{num}",
                    )
                else:
                    lines.append(
                        f"DELETE FROM naijue_erp.finance_document "
                        f"WHERE number = {sql_str(f'T-{num}-DR')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' "
                        f"AND doc_kind = 'PARTY_ADJUST' AND version = 1 AND ({companion_guard});"
                    )
            else:
                lines.append(
                    f"DELETE FROM naijue_erp.finance_document "
                    f"WHERE number = {sql_str(f'T-{num}-DR')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' "
                    f"AND doc_kind = 'PARTY_ADJUST' AND version = 1 AND ({companion_guard});"
                )
                if disc != ZERO:
                    emit_finance_doc(
                        doc_key=f"TPLUS_FK:{num}",
                        number=f"T-{num}",
                        doc_kind="PARTY_ADJUST",
                        business_date=str(info["date"]),
                        party_kind=pkind,
                        party_id=pid,
                        adjust_direction="PAYABLE_DOWN" if disc > ZERO else "PAYABLE_UP",
                        total_amount=abs(disc),
                        note=f"[原T+付款单纯折让] {base_note or num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        where_sql_guard=companion_guard,
                    )
                else:
                    claim_doc_number(f"T-{num}", f"TPLUS_FK:{num}", src_num)
                    lines.append(
                        f"DELETE FROM naijue_erp.finance_document "
                        f"WHERE number = {sql_str(f'T-{num}')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' AND version = 1 "
                        f"AND ({companion_guard});"
                    )

    # 8. Non-retail Receipts (单据/收款单.xlsx) — exclude AC-05 POS retail auto-receipts already in sales_settlement;
    # preserve positive receipts, red-ink customer refunds, mixed-account nets, and signed discounts
    sk_path = os.path.join(docs_dir, "收款单.xlsx")
    if os.path.exists(sk_path):
        sk_rows = rows_as_dicts(next(iter(read_xlsx_sheets(sk_path).values())), "单据编号", require_header=True, required_all_cols=("单据编号", "收款金额"))
        sk_grouped: dict[str, dict[str, object]] = {}
        retail_sk_nums: set[str] = set()
        for r in sk_rows:
            num = r.get("单据编号", "").strip()
            ccode = r.get("结算客户编码", "").strip()
            cname = r.get("结算客户", "").strip()
            amt = to_dec(r.get("收款金额"))
            disc = to_dec(r.get("折让"))
            if not num:
                if amt != ZERO or disc != ZERO:
                    raise ValueError(f"Receipt row with non-zero amount/discount ({amt}/{disc}) is missing document number")
                continue
            # Skip retail POS auto-receipts (AC-05-* / 零售客户) which already exist in sales_settlement;
            # fail closed if a single receipt document mixes retail and non-retail customers.
            if ccode.startswith("AC-05") or "零售客户" in cname:
                if num in sk_grouped:
                    raise ValueError(f"Mixed retail and non-retail customer rows on receipt document {num}")
                retail_sk_nums.add(num)
                stats["skipped_retail_sk"] += 1
                continue
            if num in retail_sk_nums:
                raise ValueError(f"Mixed retail and non-retail customer rows on receipt document {num}")
            acc_id = find_account_id(r.get("账号名称"))
            if num not in sk_grouped:
                sk_grouped[num] = {
                    "date": excel_date_to_iso(r.get("单据日期")),
                    "ccode": ccode,
                    "cname": cname,
                    "discount": disc,
                    "note": r.get("备注", "").strip() or None,
                    "creator": r.get("业务员", "").strip() or None,
                    "settlements": [],
                    "has_unmatched_account": False,
                }
            else:
                merge_grouped_party(sk_grouped[num], "ccode", "cname", ccode, cname, "receipt document", num)
                if disc != ZERO:
                    prev_disc = Decimal(sk_grouped[num]["discount"])  # type: ignore[arg-type]
                    if prev_disc == ZERO:
                        sk_grouped[num]["discount"] = disc
                    elif prev_disc != disc:
                        raise ValueError(f"Conflicting discount amounts ({prev_disc} vs {disc}) on receipt document {num}")
            if amt != ZERO:
                if acc_id:
                    sk_grouped[num]["settlements"].append((acc_id, amt))  # type: ignore[union-attr]
                else:
                    sk_grouped[num]["has_unmatched_account"] = True

        if retail_sk_nums:
            # Clean up ONLY existing untouched TPLUS_SK* rows (parent / -DR / -ZZ<k>) whose deterministic UUID
            # proves they originated from 收入/收款单 (TPLUS_SK), never touching same-numbered TPLUS_FK transfers.
            retail_cleanup_ids: list[str] = []
            for rnum in sorted(retail_sk_nums):
                rsrc = f"SK:{rnum}"
                parent_num = f"T-{rnum}"
                if parent_num in emitted_doc_numbers:
                    raise ValueError(
                        f"Duplicate finance document number {parent_num!r} between retail receipt and {emitted_doc_numbers[parent_num]!r}"
                    )
                emitted_doc_numbers[parent_num] = f"TPLUS_SK:{rnum}"
                expected_parent_id = det_uuid("finance_doc", f"TPLUS_SK:{rnum}")
                if parent_num in existing_doc_meta_by_number:
                    prev_id, prev_src = existing_doc_meta_by_number[parent_num]
                    if prev_id == expected_parent_id and prev_src == rsrc:
                        retail_cleanup_ids.append(prev_id)
                dr_num = f"T-{rnum}-DR"
                if dr_num in existing_doc_meta_by_number:
                    prev_id, prev_src = existing_doc_meta_by_number[dr_num]
                    if prev_id == det_uuid("finance_doc", f"TPLUS_SK_DR:{rnum}") and prev_src == rsrc:
                        retail_cleanup_ids.append(prev_id)
                zz_prefix = f"T-{rnum}-ZZ"
                for existing_num, prev_id in existing_doc_meta_by_source.get(rsrc, ()):
                    if existing_num.startswith(zz_prefix):
                        suffix = existing_num[len(zz_prefix):]
                        if suffix.isdigit() and prev_id == det_uuid("finance_doc", f"TPLUS_SK_XFER:{rnum}:{int(suffix)}"):
                            retail_cleanup_ids.append(prev_id)
            if retail_cleanup_ids:
                id_arr = ", ".join(sql_str(cid) for cid in sorted(set(retail_cleanup_ids)))
                lines.append(
                    f"DELETE FROM naijue_erp.finance_document d "
                    f"WHERE d.origin_kind = 'TPLUS_HISTORY' AND d.version = 1 "
                    f"AND d.id = ANY(ARRAY[{id_arr}]::uuid[]) "
                    f"AND NOT EXISTS ("
                    f"SELECT 1 FROM naijue_erp.finance_document e "
                    f"WHERE e.origin_kind = 'TPLUS_HISTORY' AND e.version > 1 AND e.source_number = d.source_number"
                    f");"
                )

        for num, info in sk_grouped.items():
            src_num = f"SK:{num}"
            companion_guard = no_edited_standalone_companion_guard(num, src_num)
            if info["has_unmatched_account"]:
                raise ValueError(f"Unmatched payment account on receipt document {num}; aborting to avoid stale ledger rows")
            raw_settlements = info["settlements"]  # type: ignore[assignment]
            acc_net = {}
            for aid, a in raw_settlements:
                acc_net[aid] = acc_net.get(aid, ZERO) + a
            pos_list = sorted([[aid, v] for aid, v in acc_net.items() if v > ZERO], key=lambda x: x[1], reverse=True)
            neg_list = sorted([[aid, -v] for aid, v in acc_net.items() if v < ZERO], key=lambda x: x[1], reverse=True)
            t_idx = 0
            for n_item in neg_list:
                n_rem = Decimal(n_item[1])
                for p_item in pos_list:
                    if n_rem <= ZERO:
                        break
                    p_rem = Decimal(p_item[1])
                    if p_rem <= ZERO:
                        continue
                    take = min(p_rem, n_rem)
                    p_item[1] = p_rem - take
                    n_rem = n_rem - take
                    t_idx += 1
                    emit_finance_doc(
                        doc_key=f"TPLUS_SK_XFER:{num}:{t_idx}",
                        number=f"T-{num}-ZZ{t_idx}",
                        doc_kind="ACCOUNT_TRANSFER",
                        business_date=str(info["date"]),
                        from_account_id=str(n_item[0]),
                        to_account_id=str(p_item[0]),
                        total_amount=take,
                        note=f"[原T+收款单跨户结算调账] {num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        forbid_edited_parent_number=f"T-{num}",
                        where_sql_guard=companion_guard,
                    )
                n_item[1] = n_rem
            cleanup_stale_zz(num, t_idx, "TPLUS_SK_XFER", src_num)

            pos_settlements = [(str(aid), Decimal(rem)) for aid, rem in pos_list if Decimal(rem) > ZERO]
            neg_settlements = [(str(aid), Decimal(rem)) for aid, rem in neg_list if Decimal(rem) > ZERO]
            net_cash = sum((a for _, a in pos_settlements), ZERO) - sum((a for _, a in neg_settlements), ZERO)
            disc = Decimal(info["discount"])  # type: ignore[arg-type]
            pkind, pid = (
                resolve_party(str(info["ccode"]), str(info["cname"]), "CUSTOMER")
                if (net_cash != ZERO or disc != ZERO)
                else ("", "")
            )
            base_note = info["note"] if isinstance(info["note"], str) else None

            if net_cash > ZERO:
                emit_finance_doc(
                    doc_key=f"TPLUS_SK:{num}",
                    number=f"T-{num}",
                    doc_kind="RECEIPT",
                    business_date=str(info["date"]),
                    party_kind=pkind,
                    party_id=pid,
                    total_amount=net_cash,
                    discount_amount=disc if disc > ZERO else ZERO,
                    note=base_note,
                    source_number=src_num,
                    source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                    settlements=pos_settlements,
                    where_sql_guard=companion_guard,
                )
                if disc < ZERO:
                    emit_finance_doc(
                        doc_key=f"TPLUS_SK_DR:{num}",
                        number=f"T-{num}-DR",
                        doc_kind="PARTY_ADJUST",
                        business_date=str(info["date"]),
                        party_kind=pkind,
                        party_id=pid,
                        adjust_direction="RECEIVABLE_UP",
                        total_amount=-disc,
                        note=f"[原T+收款单负折让调账] {base_note or num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        require_parent_synced_number=f"T-{num}",
                    )
                else:
                    lines.append(
                        f"DELETE FROM naijue_erp.finance_document "
                        f"WHERE number = {sql_str(f'T-{num}-DR')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' "
                        f"AND doc_kind = 'PARTY_ADJUST' AND version = 1 AND ({companion_guard});"
                    )
            elif net_cash < ZERO:
                emit_finance_doc(
                    doc_key=f"TPLUS_SK:{num}",
                    number=f"T-{num}",
                    doc_kind="PAYMENT",
                    business_date=str(info["date"]),
                    party_kind=pkind,
                    party_id=pid,
                    total_amount=-net_cash,
                    discount_amount=-disc if disc < ZERO else ZERO,
                    note=f"[原T+红字收款单退款] {base_note or num}",
                    source_number=src_num,
                    source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                    settlements=neg_settlements,
                    where_sql_guard=companion_guard,
                )
                if disc > ZERO:
                    emit_finance_doc(
                        doc_key=f"TPLUS_SK_DR:{num}",
                        number=f"T-{num}-DR",
                        doc_kind="PARTY_ADJUST",
                        business_date=str(info["date"]),
                        party_kind=pkind,
                        party_id=pid,
                        adjust_direction="RECEIVABLE_DOWN",
                        total_amount=disc,
                        note=f"[原T+红字收款单折让调账] {base_note or num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        require_parent_synced_number=f"T-{num}",
                    )
                else:
                    lines.append(
                        f"DELETE FROM naijue_erp.finance_document "
                        f"WHERE number = {sql_str(f'T-{num}-DR')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' "
                        f"AND doc_kind = 'PARTY_ADJUST' AND version = 1 AND ({companion_guard});"
                    )
            else:
                lines.append(
                    f"DELETE FROM naijue_erp.finance_document "
                    f"WHERE number = {sql_str(f'T-{num}-DR')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' "
                    f"AND doc_kind = 'PARTY_ADJUST' AND version = 1 AND ({companion_guard});"
                )
                if disc != ZERO:
                    emit_finance_doc(
                        doc_key=f"TPLUS_SK:{num}",
                        number=f"T-{num}",
                        doc_kind="PARTY_ADJUST",
                        business_date=str(info["date"]),
                        party_kind=pkind,
                        party_id=pid,
                        adjust_direction="RECEIVABLE_DOWN" if disc > ZERO else "RECEIVABLE_UP",
                        total_amount=abs(disc),
                        note=f"[原T+收款单纯折让] {base_note or num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        where_sql_guard=companion_guard,
                    )
                else:
                    claim_doc_number(f"T-{num}", f"TPLUS_SK:{num}", src_num)
                    lines.append(
                        f"DELETE FROM naijue_erp.finance_document "
                        f"WHERE number = {sql_str(f'T-{num}')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' AND version = 1 "
                        f"AND ({companion_guard});"
                    )

    # 10. Other Income & Bank Loans (单据/收入单.xlsx)
    sr_path = os.path.join(docs_dir, "收入单.xlsx")
    if os.path.exists(sr_path):
        sr_sheets = read_xlsx_sheets(sr_path)
        sr_rows = rows_as_dicts(sr_sheets.get("收入单", []), "单据编号", require_header=True, required_all_cols=("单据编号",), required_any_cols=("含税金额", "金额"))
        if "现结" not in sr_sheets:
            raise ValueError("Missing required '现结' sheet in 收入单.xlsx")
        sr_cash_rows = rows_as_dicts(sr_sheets["现结"], "收入单单据编号", require_header=True, required_all_cols=("所属收入单单据编号", "收款金额"))
        sr_cash_by_num: dict[str, list[tuple[str, Decimal]]] = defaultdict(list)
        for cr in sr_cash_rows:
            num = cr.get("所属收入单单据编号", "").strip()
            amt = to_dec(cr.get("收款金额"))
            if not num:
                if amt != ZERO:
                    raise ValueError(f"Income cash settlement row with non-zero amount ({amt}) is missing parent document number")
                continue
            aid = find_account_id(cr.get("账号名称"))
            if amt != ZERO:
                if not aid:
                    raise ValueError(f"Unmatched payment account {cr.get('账号名称')!r} on income cash row {num}")
                sr_cash_by_num[num].append((aid, amt))

        sr_grouped: dict[str, dict[str, object]] = {}
        for r in sr_rows:
            num = r.get("单据编号", "").strip()
            amt = to_dec(r.get("含税金额") or r.get("金额"))
            if not num:
                if amt != ZERO:
                    raise ValueError(f"Income row with non-zero amount ({amt}) is missing document number")
                continue
            icode = r.get("收入编码", "").strip()
            iname = r.get("收入名称", "").strip()
            if num not in sr_grouped:
                sr_grouped[num] = {
                    "date": excel_date_to_iso(r.get("单据日期")),
                    "icode": icode,
                    "iname": iname,
                    "pcode": r.get("往来单位编码", "").strip(),
                    "pname": r.get("往来单位", "").strip(),
                    "note": r.get("备注", "").strip() or None,
                    "creator": r.get("业务员", "").strip() or None,
                    "lines": [],
                }
            else:
                merge_grouped_party(
                    sr_grouped[num],
                    "pcode",
                    "pname",
                    r.get("往来单位编码", "").strip(),
                    r.get("往来单位", "").strip(),
                    "income document",
                    num,
                )
            sr_grouped[num]["lines"].append((icode, iname, amt))  # type: ignore[union-attr]

        orphan_sr_cash = sorted(set(sr_cash_by_num) - set(sr_grouped))
        if orphan_sr_cash:
            raise ValueError(f"Orphan income cash settlement rows without matching income header: {orphan_sr_cash[:5]}")
        for num, info in sr_grouped.items():
            src_num = f"SR:{num}"
            companion_guard = no_edited_standalone_companion_guard(num, src_num)
            raw_lines: list[tuple[str, str, Decimal]] = info["lines"]  # type: ignore[assignment]
            net_total = sum((a for _, _, a in raw_lines), ZERO)
            note_text = str(info["note"] or "")
            is_loan = any(ic == "004" or "贷款" in iname or "借款" in note_text for ic, iname, _ in raw_lines)
            is_cd_deposit = bool(re.search(r"大额存单|定期|存单|理财", note_text)) or any(
                re.search(r"大额存单|定期|存单|理财", iname) for _, iname, _ in raw_lines
            )
            cash_entries = sr_cash_by_num.get(num, [])

            # Preserve exact per-account cash movement BEFORE skipping zero-net bills:
            # net by account first, then represent any opposite-sign offset as an explicit ACCOUNT_TRANSFER
            # between disjoint accounts so every account balance and the net cash sum conserve to the penny.
            acc_net: dict[str, Decimal] = {}
            for aid, a in cash_entries:
                acc_net[aid] = acc_net.get(aid, ZERO) + a
            expect_inflow = net_total >= ZERO
            sign = Decimal("1") if expect_inflow else Decimal("-1")
            prim_list = sorted(
                [[aid, val * sign] for aid, val in acc_net.items() if val * sign > ZERO],
                key=lambda x: x[1],
                reverse=True,
            )
            counter_list = sorted(
                [[aid, -(val * sign)] for aid, val in acc_net.items() if val * sign < ZERO],
                key=lambda x: x[1],
                reverse=True,
            )
            mixed_transfers: list[tuple[str, str, Decimal]] = []
            leftover_counter: list[tuple[str, Decimal]] = []
            for c_item in counter_list:
                c_acc = str(c_item[0])
                c_rem = Decimal(c_item[1])
                for p_item in prim_list:
                    if c_rem <= ZERO:
                        break
                    p_rem = Decimal(p_item[1])
                    if p_rem <= ZERO:
                        continue
                    take = min(p_rem, c_rem)
                    p_item[1] = p_rem - take
                    c_rem = c_rem - take
                    p_acc = str(p_item[0])
                    # expect_inflow: p_acc had +orig, c_acc had -take -> p_acc gets (orig - take) + transfer(c_acc -> p_acc, take)
                    # expect_outflow: p_acc had -orig, c_acc had +take -> p_acc pays (orig - take) + transfer(p_acc -> c_acc, take)
                    mixed_transfers.append((c_acc, p_acc, take) if expect_inflow else (p_acc, c_acc, take))
                if c_rem > ZERO:
                    leftover_counter.append((c_acc, c_rem))
            signed_settlements: list[tuple[str, Decimal]] = [
                (str(aid), Decimal(rem)) for aid, rem in prim_list if Decimal(rem) > ZERO
            ]
            settle_sum = sum((a for _, a in signed_settlements), ZERO)
            for t_idx, (from_acc, to_acc, t_amt) in enumerate(mixed_transfers, start=1):
                emit_finance_doc(
                    doc_key=f"TPLUS_SR_XFER:{num}:{t_idx}",
                    number=f"T-{num}-ZZ{t_idx}",
                    doc_kind="ACCOUNT_TRANSFER",
                    business_date=str(info["date"]),
                    from_account_id=from_acc,
                    to_account_id=to_acc,
                    total_amount=t_amt,
                    note=f"[原T+收入单跨户结算调账] {num}",
                    source_number=src_num,
                    source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                    forbid_edited_parent_number=f"T-{num}",
                    where_sql_guard=companion_guard,
                )
            cleanup_stale_zz(num, len(mixed_transfers), "TPLUS_SR_XFER", src_num)
            emitted_sr_companions: set[str] = set()
            if leftover_counter:
                left_total = sum((a for _, a in leftover_counter), ZERO)
                if expect_inflow:
                    if is_loan or is_cd_deposit:
                        fallback_party = bank_loan_party_id if is_loan else cd_invest_party_id
                        pkind, pid = (
                            resolve_party(str(info["pcode"]), str(info["pname"]), "OTHER_PARTY")
                            if (info["pcode"] or info["pname"])
                            else ("OTHER_PARTY", fallback_party)
                        )
                        emitted_sr_companions.add("-EX")
                        emit_finance_doc(
                            doc_key=f"TPLUS_SR_EXOUT:{num}",
                            number=f"T-{num}-EX",
                            doc_kind="PAYMENT",
                            business_date=str(info["date"]),
                            party_kind=pkind,
                            party_id=pid,
                            total_amount=left_total,
                            note=f"[原T+资金收入单超额退款] {num}",
                            source_number=src_num,
                            source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                            settlements=leftover_counter,
                            forbid_edited_parent_number=f"T-{num}",
                            where_sql_guard=companion_guard,
                        )
                    else:
                        raise ValueError(
                            f"Unsupported excess cash outflow ({left_total}) on non-capital income document {num}: "
                            "positive-only finance schema cannot silently fabricate AR or expenses"
                        )
                elif is_loan or is_cd_deposit:
                    fallback_party = bank_loan_party_id if is_loan else cd_invest_party_id
                    pkind, pid = (
                        resolve_party(str(info["pcode"]), str(info["pname"]), "OTHER_PARTY")
                        if (info["pcode"] or info["pname"])
                        else ("OTHER_PARTY", fallback_party)
                    )
                    emitted_sr_companions.add("-IN")
                    emit_finance_doc(
                        doc_key=f"TPLUS_SR_EXIN:{num}",
                        number=f"T-{num}-IN",
                        doc_kind="RECEIPT",
                        business_date=str(info["date"]),
                        party_kind=pkind,
                        party_id=pid,
                        total_amount=left_total,
                        note=f"[原T+资金收入单混合结算超额收款] {num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        settlements=leftover_counter,
                        forbid_edited_parent_number=f"T-{num}",
                        where_sql_guard=companion_guard,
                    )
                else:
                    raise ValueError(
                        f"Unsupported excess cash inflow ({left_total}) on negative non-capital income document {num}"
                    )

            if net_total == ZERO:
                # Any cross-account cash transfers on a zero-net income bill were already emitted above.
                if signed_settlements:
                    if is_loan or is_cd_deposit:
                        fallback_party = bank_loan_party_id if is_loan else cd_invest_party_id
                        pkind, pid = (
                            resolve_party(str(info["pcode"]), str(info["pname"]), "OTHER_PARTY")
                            if (info["pcode"] or info["pname"])
                            else ("OTHER_PARTY", fallback_party)
                        )
                        emitted_sr_companions.add("-ZIN")
                        emit_finance_doc(
                            doc_key=f"TPLUS_SR_ZERO_IN:{num}",
                            number=f"T-{num}-ZIN",
                            doc_kind="RECEIPT",
                            business_date=str(info["date"]),
                            party_kind=pkind,
                            party_id=pid,
                            total_amount=settle_sum,
                            note=f"[原T+零净额资金单净收款] {num}",
                            source_number=src_num,
                            source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                            settlements=signed_settlements,
                            forbid_edited_parent_number=f"T-{num}",
                            where_sql_guard=companion_guard,
                        )
                    else:
                        raise ValueError(
                            f"Unsupported non-zero net cash inflow ({settle_sum}) on zero-net non-capital income document {num}"
                        )
                claim_doc_number(f"T-{num}", f"TPLUS_SR:{num}", src_num)
                for stale_sfx in ("", "-AP", "-EX", "-IN", "-ZIN"):
                    if stale_sfx not in emitted_sr_companions:
                        lines.append(
                            f"DELETE FROM naijue_erp.finance_document "
                            f"WHERE number = {sql_str(f'T-{num}{stale_sfx}')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' AND version = 1 "
                            f"AND ({companion_guard});"
                        )
                continue

            for stale_sfx in ("-EX", "-IN", "-ZIN"):
                if stale_sfx not in emitted_sr_companions:
                    lines.append(
                        f"DELETE FROM naijue_erp.finance_document "
                        f"WHERE number = {sql_str(f'T-{num}{stale_sfx}')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' AND version = 1 "
                        f"AND ({companion_guard});"
                    )

            abs_amt = abs(net_total)

            if is_loan or is_cd_deposit:
                fallback_party = bank_loan_party_id if is_loan else cd_invest_party_id
                label_prefix = "贷款" if is_loan else "存单/定期"
                pkind, pid = (
                    resolve_party(str(info["pcode"]), str(info["pname"]), "OTHER_PARTY")
                    if (info["pcode"] or info["pname"])
                    else ("OTHER_PARTY", fallback_party)
                )
                if not signed_settlements:
                    # Unpaid capital adjustment without cash movement -> PARTY_ADJUST (no fake fund movement)
                    emit_finance_doc(
                        doc_key=f"TPLUS_SR:{num}",
                        number=f"T-{num}",
                        doc_kind="PARTY_ADJUST",
                        business_date=str(info["date"]),
                        party_kind=pkind,
                        party_id=pid,
                        adjust_direction="PAYABLE_UP" if net_total > ZERO else "PAYABLE_DOWN",
                        total_amount=abs_amt,
                        note=f"[原T+未现结{label_prefix}单] {info['note'] or info['iname']}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        where_sql_guard=companion_guard,
                    )
                else:
                    if settle_sum != abs_amt:
                        raise ValueError(
                            f"Unsupported partially/over-settled capital document {num}: "
                            f"bill={abs_amt}, settled={settle_sum}"
                        )
                    emit_finance_doc(
                        doc_key=f"TPLUS_SR:{num}",
                        number=f"T-{num}",
                        doc_kind="RECEIPT" if net_total > ZERO else "PAYMENT",
                        business_date=str(info["date"]),
                        party_kind=pkind,
                        party_id=pid,
                        total_amount=abs_amt,
                        note=f"[原T+{label_prefix}收入单] {info['note'] or info['iname']}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        settlements=signed_settlements,
                        where_sql_guard=companion_guard,
                    )
                lines.append(
                    f"DELETE FROM naijue_erp.finance_document "
                    f"WHERE number = {sql_str(f'T-{num}-AP')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' "
                    f"AND doc_kind = 'PARTY_ADJUST' AND version = 1 AND ({companion_guard});"
                )
            elif net_total > ZERO:
                raw_inc_lines: list[tuple[str, Decimal, str | None]] = []
                for ic, iname, lamt in raw_lines:
                    if lamt == ZERO:
                        continue
                    cid = cat_id_by_key.get(("INCOME", ic))
                    if not cid:
                        raise ValueError(f"Unmatched income category code {ic!r} on operating income document {num}")
                    raw_inc_lines.append((cid, lamt, info["note"] if isinstance(info["note"], str) else iname))
                # Net by income category; fail closed on cross-category negative offsets so no category is misstated
                inc_by_cat: dict[str, tuple[Decimal, str | None]] = {}
                for cid, lamt, purp in raw_inc_lines:
                    prev_a, prev_p = inc_by_cat.get(cid, (ZERO, None))
                    inc_by_cat[cid] = (prev_a + lamt, prev_p or purp)
                inc_pos = [(cid, amt, purp) for cid, (amt, purp) in inc_by_cat.items() if amt > ZERO]
                inc_neg = [(cid, -amt, purp) for cid, (amt, purp) in inc_by_cat.items() if amt < ZERO]
                if inc_pos and inc_neg:
                    raise ValueError(
                        f"Unsupported cross-category negative offset on income document {num}: "
                        "cannot silently deduct one income category from another"
                    )
                doc_inc_lines = inc_pos
                inc_total = sum((amt for _, amt, _ in doc_inc_lines), ZERO)
                if inc_total <= ZERO:
                    raise ValueError(f"Missing positive income category total on operating income document {num} ({net_total})")
                if settle_sum > inc_total:
                    raise ValueError(f"Income cash settlement ({settle_sum}) exceeds bill total ({inc_total}) on {num}")
                emit_finance_doc(
                    doc_key=f"TPLUS_SR:{num}",
                    number=f"T-{num}",
                    doc_kind="OTHER_INCOME",
                    business_date=str(info["date"]),
                    total_amount=inc_total,
                    note=info["note"] if isinstance(info["note"], str) else None,
                    source_number=src_num,
                    source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                    doc_lines=doc_inc_lines,
                    settlements=signed_settlements,
                    where_sql_guard=companion_guard,
                )
                # If an operating income bill has an unreceived remainder, require a counterparty and record AR via PARTY_ADJUST
                unreceived = inc_total - settle_sum
                sr_pcode = str(info["pcode"])
                sr_pname = str(info["pname"])
                if unreceived > ZERO:
                    if not (sr_pcode or sr_pname):
                        raise ValueError(
                            f"Unreceived operating income remainder ({unreceived}) on document {num} is missing counterparty"
                        )
                    sr_pkind, sr_pid = resolve_party(sr_pcode, sr_pname, "CUSTOMER")
                    emit_finance_doc(
                        doc_key=f"TPLUS_SR_AP:{num}",
                        number=f"T-{num}-AP",
                        doc_kind="PARTY_ADJUST",
                        business_date=str(info["date"]),
                        party_kind=sr_pkind,
                        party_id=sr_pid,
                        adjust_direction="RECEIVABLE_UP",
                        total_amount=unreceived,
                        note=f"[原T+收入单未收挂账] {info['note'] or num}",
                        source_number=src_num,
                        source_creator=info["creator"] if isinstance(info["creator"], str) else None,
                        require_parent_synced_number=f"T-{num}",
                    )
                else:
                    lines.append(
                        f"DELETE FROM naijue_erp.finance_document "
                        f"WHERE number = {sql_str(f'T-{num}-AP')} AND source_number = {sql_str(src_num)} AND origin_kind = 'TPLUS_HISTORY' "
                        f"AND doc_kind = 'PARTY_ADJUST' AND version = 1 AND ({companion_guard});"
                    )
            elif net_total < ZERO:
                # Fail closed instead of silently fabricating phantom AR, fake expenses, or dropping cash
                raise ValueError(
                    f"Unsupported negative non-capital income document {num} ({net_total}): "
                    "positive-only finance schema cannot import red-ink operating income refunds without explicit reclassification"
                )

    # 11. Known T+ 其他应付单 (only 1 record ever in Billy's T+: 305程相杨 269,563.00)
    sup305_id = sup_by_code.get("AC-06-0305") or next((v for k, v in sup_by_name.items() if "305" in k and "程" in k), None)
    if sup305_id:
        emit_finance_doc(
            doc_key="TPLUS_QT_AP:305_CHENGYANG",
            number="T-QTYF-305-0001",
            doc_kind="PARTY_ADJUST",
            business_date="2024-07-01",
            party_kind="SUPPLIER",
            party_id=sup305_id,
            adjust_direction="PAYABLE_UP",
            total_amount=Decimal("269563.00"),
            note="T+ 历史其他应付单（305程杨）",
            source_number="QTYF-305",
        )

    # 12. Optional top-up: 银行存取款单列表.xlsx -> ACCOUNT_TRANSFER
    if bank_transfers_xlsx:
        if not os.path.exists(bank_transfers_xlsx):
            raise FileNotFoundError(f"Bank transfers workbook not found: {bank_transfers_xlsx}")
        bt_rows = rows_as_dicts(
            next(iter(read_xlsx_sheets(bank_transfers_xlsx).values())),
            "单据编号",
            require_header=True,
            required_all_cols=("单据编号",),
            required_any_cols=("金额", "转账金额"),
        )
        for r in bt_rows:
            num = r.get("单据编号", "").strip()
            from_raw = r.get("转出账号") or r.get("转出账户") or r.get("付款账号") or ""
            to_raw = r.get("转入账号") or r.get("转入账户") or r.get("收款账号") or ""
            raw_amt = r.get("金额", "").strip() or r.get("转账金额", "").strip()
            has_amt = bool(raw_amt)
            if not num:
                if has_amt and to_dec(raw_amt) != ZERO:
                    raise ValueError(
                        f"Bank transfer row with non-zero amount ({raw_amt}) is missing document number "
                        f"(from={from_raw!r}, to={to_raw!r})"
                    )
                continue
            if not has_amt:
                continue
            amt = to_dec(raw_amt)
            bt_src = f"BT:{num}"
            if amt == ZERO:
                claim_doc_number(f"T-{num}", f"TPLUS_BT:{num}", bt_src)
                lines.append(
                    f"DELETE FROM naijue_erp.finance_document "
                    f"WHERE number = {sql_str(f'T-{num}')} AND source_number = {sql_str(bt_src)} AND origin_kind = 'TPLUS_HISTORY' "
                    f"AND doc_kind = 'ACCOUNT_TRANSFER' AND version = 1;"
                )
                continue
            if amt < ZERO:
                raise ValueError(f"Negative bank transfer amount ({amt}) on document {num}")
            from_id = find_account_id(from_raw)
            to_id = find_account_id(to_raw)
            if not from_id or not to_id:
                raise ValueError(f"Unmatched bank transfer account on document {num}: from={from_raw!r}, to={to_raw!r}")
            if from_id == to_id:
                raise ValueError(f"Identical source and destination account on bank transfer document {num}: {from_raw!r}")
            emit_finance_doc(
                doc_key=f"TPLUS_BT:{num}",
                number=f"T-{num}",
                doc_kind="ACCOUNT_TRANSFER",
                business_date=excel_date_to_iso(r.get("单据日期")),
                from_account_id=from_id,
                to_account_id=to_id,
                total_amount=amt,
                note=r.get("备注", "").strip() or None,
                source_number=bt_src,
            )

    # 13. Optional top-up: 其他应收单列表.xlsx -> PARTY_ADJUST (RECEIVABLE_UP)
    if other_receivables_xlsx:
        if not os.path.exists(other_receivables_xlsx):
            raise FileNotFoundError(f"Other receivables workbook not found: {other_receivables_xlsx}")
        or_rows = rows_as_dicts(
            next(iter(read_xlsx_sheets(other_receivables_xlsx).values())),
            "单据编号",
            require_header=True,
            required_all_cols=("单据编号",),
            required_any_cols=("金额", "应收金额"),
        )
        for r in or_rows:
            num = r.get("单据编号", "").strip()
            pcode = r.get("往来单位编码") or r.get("客户编码") or ""
            pname = r.get("往来单位") or r.get("客户") or ""
            raw_amt = r.get("金额", "").strip() or r.get("应收金额", "").strip()
            has_amt = bool(raw_amt)
            if not num:
                if has_amt and to_dec(raw_amt) != ZERO:
                    raise ValueError(
                        f"Other-receivable row with non-zero amount ({raw_amt}) is missing document number "
                        f"(party={pcode!r}/{pname!r})"
                    )
                continue
            if not has_amt:
                continue
            amt = to_dec(raw_amt)
            or_src = f"OR:{num}"
            if amt == ZERO:
                claim_doc_number(f"T-{num}", f"TPLUS_OR:{num}", or_src)
                lines.append(
                    f"DELETE FROM naijue_erp.finance_document "
                    f"WHERE number = {sql_str(f'T-{num}')} AND source_number = {sql_str(or_src)} AND origin_kind = 'TPLUS_HISTORY' "
                    f"AND doc_kind = 'PARTY_ADJUST' AND version = 1;"
                )
                continue
            if not (pcode or pname):
                raise ValueError(f"Missing counterparty on other-receivable document {num}")
            pkind, pid = resolve_party(pcode, pname, "OTHER_PARTY")
            emit_finance_doc(
                doc_key=f"TPLUS_OR:{num}",
                number=f"T-{num}",
                doc_kind="PARTY_ADJUST",
                business_date=excel_date_to_iso(r.get("单据日期")),
                party_kind=pkind,
                party_id=pid,
                adjust_direction="RECEIVABLE_UP" if amt > ZERO else "RECEIVABLE_DOWN",
                total_amount=abs(amt),
                note=r.get("备注", "").strip() or None,
                source_number=or_src,
            )

    # Insert post-lock legacy source_number upgrade + atomic cross-batch collision guard right after LOCK TABLE
    preamble_guard: list[str] = []
    if legacy_source_upgrades:
        for i in range(0, len(legacy_source_upgrades), 500):
            chunk = legacy_source_upgrades[i : i + 500]
            vals = ", ".join(
                f"({sql_str(doc_id)}::uuid, {sql_str(old_src)}, {sql_str(new_src)})"
                for doc_id, old_src, new_src in chunk
            )
            preamble_guard.append(
                f"UPDATE naijue_erp.finance_document d "
                f"SET source_number = v.new_src "
                f"FROM (VALUES {vals}) AS v(doc_id, old_src, new_src) "
                f"WHERE d.id = v.doc_id AND d.origin_kind = 'TPLUS_HISTORY' "
                f"AND d.source_number IS NOT DISTINCT FROM v.old_src;"
            )
    if incoming_doc_specs:
        preamble_guard.append(
            "CREATE TEMP TABLE _tplus_incoming_docs (number text PRIMARY KEY, doc_id uuid NOT NULL, legacy_doc_ids uuid[] NOT NULL, source_number text) ON COMMIT DROP;"
        )
        for i in range(0, len(incoming_doc_specs), 500):
            chunk = incoming_doc_specs[i : i + 500]
            vals = ", ".join(
                f"({sql_str(num)}, {sql_str(did)}::uuid, "
                + (
                    f"ARRAY[{', '.join(sql_str(aid) for aid in legacy_ids)}]::uuid[]"
                    if legacy_ids
                    else "ARRAY[]::uuid[]"
                )
                + f", {sql_str(src_num)})"
                for num, did, legacy_ids, src_num in chunk
            )
            preamble_guard.append(
                f"INSERT INTO _tplus_incoming_docs (number, doc_id, legacy_doc_ids, source_number) VALUES {vals};"
            )
        preamble_guard.append(
            "DO $$\n"
            "DECLARE\n"
            "  v_conflict text;\n"
            "BEGIN\n"
            "  SELECT d.number || ' (existing id=' || d.id || ', origin=' || d.origin_kind || ', src=' || COALESCE(d.source_number, '') ||\n"
            "         ' vs incoming id=' || inc.doc_id || ', src=' || COALESCE(inc.source_number, '') || ')'\n"
            "  INTO v_conflict\n"
            "  FROM _tplus_incoming_docs inc\n"
            "  JOIN naijue_erp.finance_document d ON d.number = inc.number\n"
            "  WHERE d.origin_kind <> 'TPLUS_HISTORY'\n"
            "     OR NOT (d.id = inc.doc_id OR d.id = ANY(inc.legacy_doc_ids))\n"
            "     OR (\n"
            "       d.source_number IS DISTINCT FROM inc.source_number\n"
            "       AND NOT (\n"
            "         inc.source_number LIKE '%:%'\n"
            "         AND d.source_number IS NOT DISTINCT FROM substr(inc.source_number, strpos(inc.source_number, ':') + 1)\n"
            "       )\n"
            "     )\n"
            "  LIMIT 1;\n"
            "  IF v_conflict IS NOT NULL THEN\n"
            "    RAISE EXCEPTION 'Cross-batch finance document number collision inside transaction: %', v_conflict;\n"
            "  END IF;\n"
            "  UPDATE naijue_erp.finance_document d\n"
            "  SET source_number = inc.source_number\n"
            "  FROM _tplus_incoming_docs inc\n"
            "  WHERE d.number = inc.number\n"
            "    AND d.origin_kind = 'TPLUS_HISTORY'\n"
            "    AND (d.id = inc.doc_id OR d.id = ANY(inc.legacy_doc_ids))\n"
            "    AND inc.source_number LIKE '%:%'\n"
            "    AND d.source_number IS DISTINCT FROM inc.source_number\n"
            "    AND d.source_number IS NOT DISTINCT FROM substr(inc.source_number, strpos(inc.source_number, ':') + 1);\n"
            "END $$;"
        )
    if preamble_guard:
        lines[preamble_insert_idx:preamble_insert_idx] = preamble_guard

    lines.append("COMMIT;")
    return "\n".join(lines) + "\n", dict(stats)


def main() -> int:
    parser = argparse.ArgumentParser(description="Import T+ historical finance data into naijue_erp")
    parser.add_argument("--archive-dir", default=DEFAULT_ARCHIVE_DIR, help="Path to T+ export folder")
    parser.add_argument("--bank-transfers-xlsx", default=None, help="Optional T+ 银行存取款单列表.xlsx")
    parser.add_argument("--other-receivables-xlsx", default=None, help="Optional T+ 其他应收单列表.xlsx")
    parser.add_argument(
        "--psql-cmd",
        required=True,
        help="Required shell command prefix to invoke psql for live ERP reference lookup (and SQL execution unless --dry-run is set)",
    )
    parser.add_argument("--sql-out", default=None, help="Write generated SQL to file")
    parser.add_argument("--dry-run", action="store_true", help="Parse and summarize without executing SQL")
    args = parser.parse_args()
    if not args.psql_cmd or not args.psql_cmd.strip():
        parser.error("--psql-cmd must be a non-empty command string")

    psql_argv = ["sh", "-c", args.psql_cmd]
    db_lookup: dict[str, dict[str, str]] = {}
    if psql_argv:
        # Query live lookup tables via psql meta-commands (works cleanly through SSH wrappers)
        lookup_sql = (
            "\\pset format unaligned\n"
            "\\pset tuples_only on\n"
            "\\pset fieldsep '\\t'\n"
            "SELECT 'supplier_code', code, id::text FROM naijue_erp.supplier "
            "UNION ALL SELECT 'supplier_name', name, id::text FROM naijue_erp.supplier "
            "UNION ALL SELECT 'customer_code', code, id::text FROM naijue_erp.customer "
            "UNION ALL SELECT 'customer_name', name, id::text FROM naijue_erp.customer "
            "UNION ALL SELECT 'hall_name', name, id::text FROM naijue_erp.hall "
            "UNION ALL SELECT 'account_name', name, id::text FROM naijue_erp.payment_account "
            "UNION ALL SELECT 'has_finance_tables', '1', (to_regclass('naijue_erp.finance_category') IS NOT NULL AND to_regclass('naijue_erp.other_party') IS NOT NULL AND to_regclass('naijue_erp.finance_document') IS NOT NULL)::text;\n"
        )
        proc = subprocess.run(
            ["sh", "-c", args.psql_cmd],
            input=lookup_sql,
            capture_output=True,
            text=True,
            check=True,
        )
        db_lookup = defaultdict(dict)
        ambiguous_by_kind: dict[str, set[str]] = defaultdict(set)
        for line in proc.stdout.splitlines():
            parts = line.split("\t")
            if len(parts) == 3:
                kind, key, val = parts[0], parts[1].strip(), parts[2].strip()
                if kind in ("account_name", "supplier_name", "customer_name", "hall_name"):
                    prev = db_lookup[kind].get(key)
                    if prev is not None and prev != val:
                        ambiguous_by_kind[kind].add(key)
                    else:
                        db_lookup[kind][key] = val
                else:
                    db_lookup[kind][key] = val
        for kind, dup_keys in ambiguous_by_kind.items():
            for dup_name in dup_keys:
                db_lookup[kind].pop(dup_name, None)
                db_lookup[f"ambiguous_{kind}"][dup_name] = "1"
        if db_lookup.get("has_finance_tables", {}).get("1") in ("t", "true"):
            fin_lookup_sql = (
                "\\pset format unaligned\n"
                "\\pset tuples_only on\n"
                "\\pset fieldsep '\\t'\n"
                "SELECT 'finance_category', kind || ':' || code, id::text FROM naijue_erp.finance_category "
                "UNION ALL SELECT 'other_party_code', code, id::text FROM naijue_erp.other_party "
                "UNION ALL SELECT 'other_party_name', name, id::text FROM naijue_erp.other_party "
                "UNION ALL SELECT 'existing_doc_meta', number, id::text || '|' || COALESCE(source_number, '') FROM naijue_erp.finance_document WHERE origin_kind = 'TPLUS_HISTORY';\n"
            )
            fin_proc = subprocess.run(
                ["sh", "-c", args.psql_cmd],
                input=fin_lookup_sql,
                capture_output=True,
                text=True,
                check=True,
            )
            ambiguous_other_names: set[str] = set()
            for line in fin_proc.stdout.splitlines():
                parts = line.split("\t")
                if len(parts) == 3:
                    kind, key, val = parts[0], parts[1].strip(), parts[2].strip()
                    if kind == "other_party_name":
                        prev = db_lookup[kind].get(key)
                        if prev is not None and prev != val:
                            ambiguous_other_names.add(key)
                        else:
                            db_lookup[kind][key] = val
                    else:
                        db_lookup[kind][key] = val
            for dup_other in ambiguous_other_names:
                db_lookup["other_party_name"].pop(dup_other, None)
                db_lookup["ambiguous_other_party_name"][dup_other] = "1"

    sql_text, stats = build_migration_sql(
        args.archive_dir,
        db_lookup,
        bank_transfers_xlsx=args.bank_transfers_xlsx,
        other_receivables_xlsx=args.other_receivables_xlsx,
    )

    print("T+ Finance Migration Summary:")
    for k in sorted(stats):
        print(f"  {k}: {stats[k]}")
    print(f"  generated_sql_bytes: {len(sql_text.encode('utf-8'))}")

    if args.sql_out:
        with open(args.sql_out, "w", encoding="utf-8") as f:
            f.write(sql_text)
        print(f"SQL written to: {args.sql_out}")

    if not args.dry_run and args.psql_cmd:
        proc = subprocess.run(
            ["sh", "-c", args.psql_cmd],
            input=sql_text,
            capture_output=True,
            text=True,
        )
        if proc.returncode != 0:
            print("Migration SQL failed:", file=sys.stderr)
            print(proc.stderr[-3000:], file=sys.stderr)
            return proc.returncode
        print("Migration SQL applied successfully.")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
