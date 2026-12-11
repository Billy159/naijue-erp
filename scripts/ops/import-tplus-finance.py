#!/usr/bin/env python3
"""
Naijue ERP · Clean 1:1 T+ Finance Historical Importer & Balance Reconciler.

Design principles (finalized):
- 1:1 import with ZERO synthetic companion docs (-AP/-RF/-DR/-ZZ/-EX/-IN/-ZIN removed).
- Permanent Option A unified numbering bound to source_number:
    EXPENSE / PAYMENT  -> ZC-YYYY-MM-NNNN
    RECEIPT / INCOME   -> SK-YYYY-MM-NNNN
    ACCOUNT_TRANSFER   -> ZZ-YYYY-MM-NNNN
    PARTY_ADJUST       -> QZ-YYYY-MM-NNNN
- Re-import preserves existing assigned numbers, bumps optimistic-lock version on updates, and never overwrites manually edited docs (version != importer_version).
- NO other_party table: uses ONLY existing supplier and customer tables.
- Exact 12.7 deduplication:
    * 付款单.xlsx: imports 直接付款 (+ non-outlier 预付款); skips 100% of 普通付款 (verified mirror of 216 往来费用现结 + 8 进货现结).
    * 收款单.xlsx: imports 直接收款 + 预收款; deduplicates 普通收款 against DB sales_settlement (by date + account + amount).
    * 费用单.xlsx & 收入单.xlsx: 1:1 signed lines & signed settlements directly.
    * Auto-detects supplementary T+ exports when present: 银行存取款单*.xlsx, 其他应收单*.xlsx, 其他应付单*.xlsx.
- Optional --verify-balances compares DB balances against T+ 现金银行余额表*.xlsx & 往来余额表*.xlsx to 0.00 diff.
"""
from __future__ import annotations

import argparse
import datetime as dt
import glob
import os
import re
import sys
import uuid
from collections import Counter, defaultdict, deque
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from pathlib import Path
from typing import Any

import openpyxl
import psycopg

NS = uuid.UUID("a2d5c4e2-6b4d-4d8e-9b5a-7f8a1e2c3d4f")
OUTLIER_ABS_THRESHOLD = Decimal("100000000.00")  # Flag 100M+ corrupted rows like FK-2026-03-0002 (65.2B)

# Canonical ~25 standard expense categories enabled by default for daily entry;
# all other historical categories stay in DB with enabled=false to preserve 100% history.
CANONICAL_EXPENSE_RULES: list[tuple[str, str, str, str]] = [
    # (code, canonical_name, stat_group, description)
    ("0001", "基本工资", "STAFF_PAYROLL", "门店导购及总部工资、提成"),
    ("0002", "社保与公积金", "STAFF_PAYROLL", "公司承担的社保与公积金"),
    ("0003", "奖金与福利补贴", "STAFF_PAYROLL", "员工奖金、餐补、节日福利"),
    ("0101", "商场租金与扣点", "MALL_RENT_COMM", "专柜保底租金、提点扣费、保底差额"),
    ("0102", "商场推广与促销费", "MALL_RENT_COMM", "商场活动费、促销企划、联营宣传费"),
    ("0103", "商场刷卡手续费", "MALL_RENT_COMM", "商场POS及收单刷卡手续费"),
    ("0208", "物业水电能源费", "MALL_UTILITY_MISC", "电费、水费、空调能源费、物业费"),
    ("0209", "专柜装修与道具费", "MALL_UTILITY_MISC", "专柜道具、灯具维修、陈列装修"),
    ("0210", "商场管理与杂费", "MALL_UTILITY_MISC", "商场保洁、垃圾清运、网络通讯等杂费"),
    ("030201", "仓库租金", "LOGISTICS_WAREHOUSE", "多立方总仓及中转仓房租"),
    ("031501", "快递与物流运费", "LOGISTICS_WAREHOUSE", "顺丰、德邦、货拉拉调拨与发货运费"),
    ("031502", "包装袋与吊牌耗材", "LOGISTICS_WAREHOUSE", "手提袋、包装盒、吊牌、胶带耗材"),
    ("031101", "差旅交通住宿费", "TRAVEL_OFFICE_TAX", "高铁机票、酒店住宿、打车加油过路费"),
    ("030501", "办公用品与日用品", "TRAVEL_OFFICE_TAX", "办公耗材、打印纸、日常杂费"),
    ("030601", "业务招待与餐费", "TRAVEL_OFFICE_TAX", "客户招待、工作餐与聚餐费用"),
    ("030701", "银行与支付手续费", "TRAVEL_OFFICE_TAX", "转账手续费、收款码提现费、账户年费"),
    ("030801", "税费与残保金", "TRAVEL_OFFICE_TAX", "增值税、附加税、印花税、残保金"),
    ("030901", "软件与通讯服务费", "TRAVEL_OFFICE_TAX", "ERP/云服务、电话宽带、微信认证费"),
    ("031001", "财税代理与咨询费", "TRAVEL_OFFICE_TAX", "代账费、审计与法务咨询费"),
    ("031201", "衣服改裤脚与售后维修", "TRAVEL_OFFICE_TAX", "裁缝修改费、干洗熨烫、客诉补偿"),
    ("031301", "车辆油费与保养维修", "TRAVEL_OFFICE_TAX", "公车油费、停车费、保险及保养"),
    ("031401", "广告与线上推广费", "TRAVEL_OFFICE_TAX", "抖音/小红书推广、宣传物料印刷"),
    ("031601", "商品样衣与打版费", "TRAVEL_OFFICE_TAX", "研发样衣采购、版房费用"),
    ("031701", "资产购置与设备维修", "TRAVEL_OFFICE_TAX", "电脑、扫码枪、挂烫机、货架购置维修"),
    ("0399", "其他经营费用", "TRAVEL_OFFICE_TAX", "无法归入上述项目的零星经营支出"),
]
CANONICAL_CODES = {c[0] for c in CANONICAL_EXPENSE_RULES}


def det_uuid(kind: str, key: str) -> str:
    return str(uuid.uuid5(NS, f"{kind}:{key}"))


def clean_str(val: Any) -> str:
    if val is None:
        return ""
    s = str(val).strip()
    return "" if s.lower() == "none" else s


def to_dec(val: Any) -> Decimal:
    if val is None or val == "":
        return Decimal("0.00")
    if isinstance(val, Decimal):
        return val.quantize(Decimal("0.01"))
    s = str(val).strip().replace(",", "").replace("¥", "").replace("￥", "")
    if not s or s in ("-", "—"):
        return Decimal("0.00")
    try:
        return Decimal(s).quantize(Decimal("0.01"))
    except InvalidOperation as exc:
        raise ValueError(f"非法金额值: {val!r}") from exc


def parse_date(val: Any) -> str | None:
    if val is None or val == "":
        return None
    if isinstance(val, (dt.datetime, dt.date)):
        return val.strftime("%Y-%m-%d")
    if isinstance(val, (int, float)):
        if 20000 <= val <= 80000:
            return (dt.date(1899, 12, 30) + dt.timedelta(days=int(val))).strftime("%Y-%m-%d")
        return None
    s = str(val).strip()
    m = re.match(r"(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})", s) or re.match(r"(\d{4})年(\d{1,2})月(\d{1,2})日?", s)
    if m:
        try:
            return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3))).strftime("%Y-%m-%d")
        except ValueError:
            return None
    if re.match(r"^\d{5}(\.\d+)?$", s):
        serial = int(float(s))
        if 20000 <= serial <= 80000:
            return (dt.date(1899, 12, 30) + dt.timedelta(days=serial)).strftime("%Y-%m-%d")
    return None


def parse_excel_ts(val: Any) -> int | None:
    """Return exact integer microseconds since 1899-12-30 00:00:00 (UTC+8 local) so timestamp diffs have zero float error."""
    if val is None or val == "":
        return None
    if isinstance(val, (int, float)):
        fv = float(val)
        return int(round(fv * 86_400_000_000)) if 20000 <= fv <= 80000 else None
    if isinstance(val, dt.datetime):
        local_dt = val.astimezone(dt.timezone(dt.timedelta(hours=8))).replace(tzinfo=None) if val.tzinfo is not None else val
        delta = local_dt - dt.datetime(1899, 12, 30)
        return delta.days * 86_400_000_000 + delta.seconds * 1_000_000 + delta.microseconds
    if isinstance(val, dt.date):
        return (val - dt.date(1899, 12, 30)).days * 86_400_000_000
    s = str(val).strip()
    if re.match(r"^\d{5}(\.\d+)?$", s):
        dv = Decimal(s)
        return int((dv * Decimal(86_400_000_000)).to_integral_value(rounding=ROUND_HALF_UP)) if 20000 <= dv <= 80000 else None
    iso_s = s.replace("/", "-")
    if iso_s.endswith(("Z", "z")):
        iso_s = iso_s[:-1] + "+00:00"
    iso_s = re.sub(r"\.(\d+)", lambda m: "." + m.group(1)[:6].ljust(6, "0"), iso_s)
    try:
        d = dt.datetime.fromisoformat(iso_s)
        local_dt = d.astimezone(dt.timezone(dt.timedelta(hours=8))).replace(tzinfo=None) if d.tzinfo is not None else d
        delta = local_dt - dt.datetime(1899, 12, 30)
        return delta.days * 86_400_000_000 + delta.seconds * 1_000_000 + delta.microseconds
    except ValueError:
        pass
    for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S.%f", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d"):
        try:
            d = dt.datetime.strptime(iso_s, fmt)
            delta = d - dt.datetime(1899, 12, 30)
            return delta.days * 86_400_000_000 + delta.seconds * 1_000_000 + delta.microseconds
        except ValueError:
            continue
    return None


def _parse_ws_rows(ws: Any) -> list[dict[str, Any]]:
    raw_rows = list(ws.iter_rows(values_only=True))
    if not raw_rows:
        return []
    header_idx = 0
    for idx, row in enumerate(raw_rows[:12]):
        cells = [clean_str(c).lstrip("*") for c in row if clean_str(c)]
        joined = "".join(cells)
        if len(cells) >= 2 and any(
            k in joined
            for k in (
                "单据编号", "所属", "编码", "单据日期", "账号", "往来单位",
                "结算客户", "供应商", "客户", "费用名称", "收入名称", "期初余额", "期末余额",
            )
        ):
            header_idx = idx
            break
    headers = [clean_str(c).lstrip("*") for c in raw_rows[header_idx]]
    out: list[dict[str, Any]] = []
    for row in raw_rows[header_idx + 1:]:
        if not any(c is not None and str(c).strip() != "" for c in row):
            continue
        first_non_empty = next((clean_str(c) for c in row[:4] if clean_str(c)), "")
        if first_non_empty in ("合计", "总计", "小计") or first_non_empty.startswith("说明："):
            continue
        rec: dict[str, Any] = {}
        for i, h in enumerate(headers):
            if not h:
                continue
            val = row[i] if i < len(row) else None
            # Preserve first non-empty value when T+ exports duplicate column names (e.g. header 备注 + line 备注)
            if h not in rec or (clean_str(rec[h]) == "" and clean_str(val) != ""):
                rec[h] = val
        out.append(rec)
    return out


def _has_known_tplus_headers(rows: list[dict[str, Any]]) -> bool:
    if not rows:
        return False
    joined = "".join(rows[0].keys())
    return any(
        k in joined
        for k in (
            "单据编号", "所属", "编码", "单据日期", "账号", "往来单位",
            "结算客户", "供应商", "客户", "费用名称", "收入名称", "名称", "期初余额", "期末余额", "金额",
        )
    )


def _matches_col_groups(rows: list[dict[str, Any]], col_groups: tuple[tuple[str, ...], ...]) -> bool:
    if not rows:
        return False
    cols = set(rows[0].keys())
    return all(any(c in cols for c in grp) for grp in col_groups)


def read_sheet_rows(
    path: Path,
    sheet_name: str | None = None,
    *,
    required_col_groups: tuple[tuple[str, ...], ...] = (),
) -> list[dict[str, Any]]:
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        if sheet_name:
            return _parse_ws_rows(wb[sheet_name])
        primary_names = [n for n in wb.sheetnames if "现结" not in n and "核销" not in n]
        if not primary_names:
            return _parse_ws_rows(wb.worksheets[0])
        active_name = wb.active.title if wb.active is not None else None
        candidates = (
            [active_name, *[n for n in primary_names if n != active_name]]
            if active_name in primary_names
            else primary_names
        )
        fallback_rows: list[dict[str, Any]] | None = None
        for name in candidates:
            rows = _parse_ws_rows(wb[name])
            if not rows:
                continue
            if required_col_groups:
                if _matches_col_groups(rows, required_col_groups):
                    return rows
            elif _has_known_tplus_headers(rows):
                return rows
            if fallback_rows is None:
                fallback_rows = rows
        return fallback_rows or []
    finally:
        wb.close()


def read_all_sheets(path: Path) -> list[tuple[str, list[dict[str, Any]]]]:
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        return [(name, _parse_ws_rows(wb[name])) for name in wb.sheetnames]
    finally:
        wb.close()


def assert_has_any_column(rows: list[dict[str, Any]], expected_cols: tuple[str, ...], doc_label: str) -> None:
    if rows and not any(c in rows[0] for c in expected_cols):
        raise ValueError(f"{doc_label} 缺少可识别的金额列（期望列之一: {list(expected_cols)}），中止导入以防误判零金额删单")


def read_cash_settlement_sheet(
    path: Path,
    expected_amount_cols: tuple[str, ...] = ("付款金额", "收款金额", "现结金额", "实付金额", "实收金额", "金额"),
    *,
    require_non_empty: bool = True,
) -> tuple[bool, dict[str, list[dict[str, Any]]]]:
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        cash_sheets = [name for name in wb.sheetnames if "现结" in name]
        if not cash_sheets:
            return (False, {})
        grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for cash_sheet in cash_sheets:
            cash_rows = _parse_ws_rows(wb[cash_sheet])
            assert_has_any_column(cash_rows, expected_amount_cols, f"{path.name}[{cash_sheet}]")
            for idx, rec in enumerate(cash_rows, start=2):
                doc_num = clean_str(
                    pick(
                        rec,
                        "所属费用单单据编号",
                        "所属收入单单据编号",
                        "所属进货单单据编号",
                        "所属销货单单据编号",
                        "所属单据编号",
                        "单据编号",
                    )
                )
                raw_amt = pick(rec, *expected_amount_cols)
                amt = to_dec(raw_amt)
                if not doc_num:
                    if amt != 0:
                        raise ValueError(f"{path.name} [{cash_sheet}] 第 {idx} 行存在非零现结金额 ({amt}) 但缺少所属单据编号")
                    continue
                if raw_amt is None or clean_str(raw_amt) == "" or amt == 0:
                    continue
                grouped[doc_num].append(rec)
        return (bool(grouped) if require_non_empty else True, grouped)
    finally:
        wb.close()


def merge_typed_refs(refs: list[tuple[str | None, str]]) -> list[tuple[str | None, str]]:
    """Preserve distinct (kind, number) pairs while upgrading untyped refs when a unique specific kind exists."""
    specific_by_num: dict[str, set[str]] = defaultdict(set)
    untyped_nums: set[str] = set()
    for kind, num in refs:
        if not num:
            continue
        if kind is not None:
            specific_by_num[num].add(kind)
        else:
            untyped_nums.add(num)
    out: list[tuple[str | None, str]] = []
    for num in sorted(set(specific_by_num.keys()) | untyped_nums):
        kinds = sorted(specific_by_num.get(num, ()))
        if kinds:
            for k in kinds:
                out.append((k, num))
        else:
            out.append((None, num))
    return out


def read_writeoff_sheet(path: Path) -> dict[str, list[tuple[str | None, str]]]:
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        wo_sheets = [name for name in wb.sheetnames if "核销" in name]
        if not wo_sheets:
            return {}
        grouped: dict[str, list[tuple[str | None, str]]] = defaultdict(list)
        for wo_sheet in wo_sheets:
            for rec in _parse_ws_rows(wb[wo_sheet]):
                doc_num = clean_str(pick(rec, "所属收款单单据编号", "所属付款单单据编号", "所属单据编号", "单据编号"))
                if not doc_num:
                    continue
                src_type = clean_str(pick(rec, "来源单据类型", "来源类型", "单据类型", "业务类型"))
                inferred_kind: str | None = None
                if any(k in src_type for k in ("进货", "采购")):
                    inferred_kind = "PO"
                elif "费用" in src_type:
                    inferred_kind = "FY"
                elif any(k in src_type for k in ("销货", "销售")):
                    inferred_kind = "SA"
                typed_cols = (
                    ("进货单号", "PO"),
                    ("采购订单号", "PO"),
                    ("费用单号", "FY"),
                    ("销货单号", "SA"),
                    ("来源单号", inferred_kind),
                    ("核销单号", inferred_kind),
                    ("业务单号", inferred_kind),
                    ("单据号", inferred_kind),
                )
                for col, kind in typed_cols:
                    val = clean_str(rec.get(col))
                    if val:
                        grouped[doc_num].append((kind, val))
        return {doc_num: merge_typed_refs(ref_list) for doc_num, ref_list in grouped.items()}
    finally:
        wb.close()


def pick(rec: dict[str, Any], *keys: str) -> Any:
    for k in keys:
        if k in rec:
            v = rec[k]
            if v is None:
                continue
            if isinstance(v, str) and v.strip() == "":
                continue
            return v
    return None


def guess_stat_group(name: str) -> str:
    if any(k in name for k in ("工资", "社保", "公积金", "薪", "提成", "奖金", "福利", "劳务")):
        return "STAFF_PAYROLL"
    if any(k in name for k in ("租金", "房租", "扣点", "抽成", "提点", "促销", "刷卡", "手续费", "推广", "联营", "商场")):
        return "MALL_RENT_COMM"
    if any(k in name for k in ("水电", "电费", "水费", "物业", "能源", "装修", "道具", "保洁", "空调")):
        return "MALL_UTILITY_MISC"
    if any(k in name for k in ("快递", "物流", "运费", "仓库", "包装", "吊牌", "货运", "顺丰", "德邦")):
        return "LOGISTICS_WAREHOUSE"
    return "TRAVEL_OFFICE_TAX"


def settlement_signature(settlements: list[tuple[str, Decimal]]) -> tuple[tuple[str, int, Decimal], ...]:
    """Aggregate settlement legs by (account_id, sign) so same-direction splits match while preserving opposite-direction cash flows."""
    by_acc_sign: dict[tuple[str, int], Decimal] = defaultdict(lambda: Decimal("0.00"))
    for acc_id, amt in settlements:
        if amt == 0:
            continue
        by_acc_sign[(acc_id, 1 if amt > 0 else -1)] += amt
    return tuple(sorted((acc_id, sign, amt) for (acc_id, sign), amt in by_acc_sign.items() if amt != 0))


def find_file(root: Path, *patterns: str, allow_multiple: bool = False) -> Path | None:
    hits: list[str] = []
    seen: set[str] = set()
    for pat in patterns:
        for h in sorted(glob.glob(str(root / "**" / pat), recursive=True)):
            if Path(h).name.startswith("~$"):
                continue
            if h not in seen:
                seen.add(h)
                hits.append(h)
    if not hits:
        return None
    if len(hits) > 1 and not allow_multiple:
        raise ValueError(f"在目录 {root} 中匹配到多份同类导入工作簿 {hits}，拒绝静默忽略其余文件，请清理重复副本或合并后再导入")
    return Path(hits[0])


def match_max_bipartite(doc_ids: list[str], adj: dict[str, list[str]]) -> dict[str, str]:
    """Deterministic, iterative (recursion-free) maximum-cardinality bipartite matching (BFS augmenting paths)."""
    match_to_doc: dict[str, str] = {}
    for start in doc_ids:
        parent_doc: dict[str, str | None] = {start: None}
        parent_edge_cand: dict[str, str] = {}
        queue: deque[str] = deque([start])
        found_cand: str | None = None
        found_doc: str | None = None
        while queue and found_cand is None:
            u = queue.popleft()
            for v in adj.get(u, ()):
                prev = match_to_doc.get(v)
                if prev is None:
                    found_cand = v
                    found_doc = u
                    break
                if prev not in parent_doc:
                    parent_doc[prev] = u
                    parent_edge_cand[prev] = v
                    queue.append(prev)
        if found_cand is not None and found_doc is not None:
            cur_u: str | None = found_doc
            cur_v = found_cand
            while cur_u is not None:
                next_u = parent_doc[cur_u]
                next_v = parent_edge_cand.get(cur_u)
                match_to_doc[cur_v] = cur_u
                cur_u = next_u
                if next_v is not None:
                    cur_v = next_v
    return {doc_id: cand_id for cand_id, doc_id in match_to_doc.items()}


# Exact integer microsecond thresholds (zero float64 rounding error)
MIRROR_TS_WINDOW_US = 10_000_000        # 10 seconds
MIRROR_TS_BACKWARD_TOL_US = 1_000       # 1 millisecond


def _cand_matches_dir(cand: dict[str, Any], dir_amt: Decimal) -> bool:
    c_cash = cand.get("cash_total", Decimal("0.00"))
    if c_cash != 0:
        return (dir_amt > 0 and c_cash > 0) or (dir_amt < 0 and c_cash < 0)
    c_tot = cand.get("doc_total")
    return c_tot is not None and ((dir_amt > 0 and c_tot > 0) or (dir_amt < 0 and c_tot < 0))


def _cand_remaining_cap(cand: dict[str, Any]) -> Decimal:
    c_tot = cand["doc_total"]
    c_cash = cand.get("cash_total", Decimal("0.00"))
    if c_cash == 0:
        return abs(c_tot)
    if (c_tot > 0 and c_cash > 0) or (c_tot < 0 and c_cash < 0):
        return max(Decimal("0.00"), abs(c_tot) - abs(c_cash))
    return Decimal("0.00")


def analyze_cap_flow(
    cap_items: list[tuple[dict[str, Any], str, Decimal, Decimal, list[dict[str, Any]]]],
    cap_remaining: dict[str, Decimal],
) -> tuple[tuple[dict[str, Any], str, Decimal, Decimal, list[dict[str, Any]], Decimal] | None, set[str]]:
    """Verify via exact Edmonds-Karp max-flow whether all items fit within source-doc remaining capacities.

    Returns (witness_infeasible_item_or_None, bottleneck_cand_ids_in_min_cut).
    """
    if not cap_items:
        return (None, set())
    items = sorted(cap_items, key=lambda x: x[0]["num"])
    all_decs: list[Decimal] = [item[3] for item in items] + list(cap_remaining.values())
    scale_exp = max(
        (
            -d.as_tuple().exponent
            for d in all_decs
            if isinstance(d.as_tuple().exponent, int) and d.as_tuple().exponent < 0
        ),
        default=2,
    )
    factor = Decimal(10) ** max(scale_exp, 2)

    def to_units(d: Decimal) -> int:
        return int((d * factor).to_integral_value())

    cand_ids = sorted(cap_remaining.keys())
    cand_idx = {cid: i for i, cid in enumerate(cand_ids)}
    m = len(items)
    k = len(cand_ids)
    source = 0
    sink = m + k + 1
    adj: list[list[list[int]]] = [[] for _ in range(sink + 1)]

    def add_edge(u: int, v: int, cap: int) -> list[int]:
        fwd = [v, cap, len(adj[v])]
        rev = [u, 0, len(adj[u])]
        adj[u].append(fwd)
        adj[v].append(rev)
        return fwd

    doc_edges: list[list[int]] = []
    total_need = 0
    for i, (_doc, _ref_label, _dir_amt, need_amt, matched_cands) in enumerate(items):
        need_u = to_units(need_amt)
        total_need += need_u
        doc_node = 1 + i
        doc_edges.append(add_edge(source, doc_node, need_u))
        for cand in matched_cands:
            if need_u > 0:
                add_edge(doc_node, 1 + m + cand_idx[cand["id"]], need_u)
    for cid, idx in cand_idx.items():
        c_u = to_units(cap_remaining[cid])
        if c_u > 0:
            add_edge(1 + m + idx, sink, c_u)

    flow = 0
    last_parent_node = [-1] * (sink + 1)
    while flow < total_need:
        parent_node = [-1] * (sink + 1)
        parent_edge = [-1] * (sink + 1)
        parent_node[source] = source
        q: deque[int] = deque([source])
        while q and parent_node[sink] < 0:
            u = q.popleft()
            for ei, (v, cap, _rev) in enumerate(adj[u]):
                if cap > 0 and parent_node[v] < 0:
                    parent_node[v] = u
                    parent_edge[v] = ei
                    q.append(v)
        last_parent_node = parent_node
        if parent_node[sink] < 0:
            break
        push = total_need - flow
        v = sink
        while v != source:
            u = parent_node[v]
            cap = adj[u][parent_edge[v]][1]
            if cap < push:
                push = cap
            v = u
        v = sink
        while v != source:
            u = parent_node[v]
            e = adj[u][parent_edge[v]]
            e[1] -= push
            adj[v][e[2]][1] += push
            v = u
        flow += push

    if flow == total_need:
        return (None, set())
    bottleneck_cands: set[str] = {
        cid for cid, idx in cand_idx.items() if last_parent_node[1 + m + idx] >= 0
    }
    for i, item in enumerate(items):
        if doc_edges[i][1] > 0:
            avail = sum((cap_remaining[c["id"]] for c in item[4]), Decimal("0.00"))
            return ((*item, avail), bottleneck_cands)
    avail = sum((cap_remaining[c["id"]] for c in items[0][4]), Decimal("0.00"))
    return ((*items[0], avail), bottleneck_cands)


def find_infeasible_cap_item(
    cap_items: list[tuple[dict[str, Any], str, Decimal, Decimal, list[dict[str, Any]]]],
    cap_remaining: dict[str, Decimal],
) -> tuple[dict[str, Any], str, Decimal, Decimal, list[dict[str, Any]], Decimal] | None:
    return analyze_cap_flow(cap_items, cap_remaining)[0]


class FinanceImporter:
    def __init__(self, conn: psycopg.Connection, data_dir: Path, opening_dir: Path | None, include_outlier: bool):
        self.conn = conn
        self.data_dir = data_dir
        self.opening_dir = opening_dir
        self.include_outlier = include_outlier
        self.stats: Counter[str] = Counter()
        self.warnings: list[str] = []

        self.halls: dict[str, str] = {}
        self.hall_name_by_id: dict[str, str] = {}
        self.accounts_by_name: dict[str, list[str]] = defaultdict(list)
        self.account_entries: list[tuple[str, str]] = []
        self.suppliers_by_code: dict[str, str] = {}
        self.suppliers_by_name: dict[str, list[str]] = defaultdict(list)
        self.supplier_name_by_id: dict[str, str] = {}
        self.customers_by_code: dict[str, str] = {}
        self.customers_by_name: dict[str, list[str]] = defaultdict(list)
        self.customer_name_by_id: dict[str, str] = {}
        self.categories_by_code: dict[tuple[str, str], str] = {}
        self.categories_by_name: dict[tuple[str, str], list[str]] = defaultdict(list)
        self.category_name_by_id: dict[str, tuple[str, str]] = {}
        self.existing_by_source: dict[str, tuple[str, str, bool]] = {}
        self.legacy_qtyf305_meta: tuple[str, str, Decimal, str] | None = None
        self.legacy_qtyf305_claimed = False
        self.legacy_companions_by_base: dict[str, list[tuple[str, str, bool]]] = defaultdict(list)
        self.legacy_po_cash_by_num: dict[str, list[tuple[str, str, bool]]] = defaultdict(list)
        self.sales_docs_by_number: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self.sales_docs_by_sig: dict[tuple[str, str, tuple[tuple[str, int, Decimal], ...]], list[dict[str, Any]]] = defaultdict(list)
        self.expense_cash_docs_by_num: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self.expense_cash_docs_by_sig: dict[tuple[str, str, str, tuple[tuple[str, int, Decimal], ...]], list[dict[str, Any]]] = defaultdict(list)
        self.purchase_cash_docs_by_num: dict[str, list[dict[str, Any]]] = defaultdict(list)
        self.purchase_cash_docs_by_sig: dict[tuple[str, str, str, tuple[tuple[str, int, Decimal], ...]], list[dict[str, Any]]] = defaultdict(list)
        self.live_po_totals: dict[tuple[str, str], Decimal] = {}
        self.all_po_keys: set[tuple[str, str]] = set()
        self.reassigned_po_targets: dict[tuple[str, str], set[str]] = defaultdict(set)
        self.imported_expense_nums: set[str] = set()
        self.imported_po_nums: set[str] = set()
        self.db_po_cash_nums: set[str] = set()

    def load_db_context(self) -> None:
        with self.conn.cursor() as cur:
            cur.execute("SELECT id, name FROM naijue_erp.hall")
            for hid, name in cur.fetchall():
                hid_s, hname = str(hid), clean_str(name)
                self.halls[hname] = hid_s
                self.hall_name_by_id[hid_s] = hname

            cur.execute("SELECT id, name FROM naijue_erp.payment_account ORDER BY name COLLATE \"C\", id")
            for aid, name in cur.fetchall():
                aid_s = str(aid)
                aname = clean_str(name)
                if aname:
                    self.accounts_by_name[aname].append(aid_s)
                    self.account_entries.append((aname, aid_s))

            cur.execute("SELECT id, code, name FROM naijue_erp.supplier ORDER BY code COLLATE \"C\", id")
            for sid, code, name in cur.fetchall():
                sid_s = str(sid)
                self.suppliers_by_code[clean_str(code)] = sid_s
                cname = clean_str(name)
                self.supplier_name_by_id[sid_s] = cname
                if cname and sid_s not in self.suppliers_by_name[cname]:
                    self.suppliers_by_name[cname].append(sid_s)

            cur.execute("SELECT id, code, name FROM naijue_erp.customer ORDER BY code COLLATE \"C\", id")
            for cid, code, name in cur.fetchall():
                cid_s = str(cid)
                self.customers_by_code[clean_str(code)] = cid_s
                cname = clean_str(name)
                self.customer_name_by_id[cid_s] = cname
                if cname and cid_s not in self.customers_by_name[cname]:
                    self.customers_by_name[cname].append(cid_s)

            cur.execute("SELECT id, kind, code, name FROM naijue_erp.finance_category ORDER BY code COLLATE \"C\", id")
            for cid, kind, code, name in cur.fetchall():
                cid_s, ccode, cname = str(cid), clean_str(code), clean_str(name)
                self.categories_by_code[(kind, ccode)] = cid_s
                if cname and cid_s not in self.categories_by_name[(kind, cname)]:
                    self.categories_by_name[(kind, cname)].append(cid_s)
                self.category_name_by_id[cid_s] = (kind, cname)

            cur.execute("SELECT id, number, doc_kind, version, importer_version, source_number, party_kind, party_id, total_amount, business_date FROM naijue_erp.finance_document WHERE source_number IS NOT NULL OR origin_kind = 'TPLUS_HISTORY'")
            for did, num, dkind, ver, imp_ver, src, pkind, pid, tot, bdt in cur.fetchall():
                did_s, num_s, is_manual = str(did), str(num), int(ver) != int(imp_ver)
                is_companion_num = bool(re.search(r"-(?:AP|RF|DR|ZZ\d*|EX|IN|ZIN)$", num_s))
                if src is not None:
                    src_s = str(src)
                    if src_s == "QTYF-305" and pkind and pid:
                        self.legacy_qtyf305_meta = (str(pkind), str(pid), to_dec(tot), str(bdt)[:10])
                    if "#legacy:" in src_s or is_companion_num:
                        base_src = src_s.split("#legacy:", 1)[0]
                        self.legacy_companions_by_base[base_src].append((did_s, num_s, is_manual))
                    else:
                        self.existing_by_source[src_s] = (did_s, num_s, is_manual)
                    m_ps = re.match(r"^(?:PO_CASH|PO|PS|CG):(.+?)(?:#legacy:.+)?$", src_s)
                    if m_ps and dkind in ("PAYMENT", "RECEIPT", "PARTY_ADJUST", "ACCOUNT_TRANSFER"):
                        po_num = m_ps.group(1)
                        if all(existing_id != did_s for existing_id, _, _ in self.legacy_po_cash_by_num[po_num]):
                            self.legacy_po_cash_by_num[po_num].append((did_s, num_s, is_manual))
                m_cash = re.match(r"^T-(.+?)(?:-|#)CASH\d*(?:-ZZ\d*)?$|^T-(.+?)-PS(?:-ZZ\d*)?$", num_s)
                if m_cash and dkind in ("PAYMENT", "RECEIPT", "PARTY_ADJUST", "ACCOUNT_TRANSFER"):
                    po_num = m_cash.group(1) or m_cash.group(2)
                    if all(existing_id != did_s for existing_id, _, _ in self.legacy_po_cash_by_num[po_num]):
                        self.legacy_po_cash_by_num[po_num].append((did_s, num_s, is_manual))

            # Load whole imported/historical sales documents with immutable original settlements for exact document-level dedup:
            # 1) Prefer sealed MIGRATE_DOCUMENT audit_change snapshot (immune to post-import ERP edits/voids)
            # 2) Fallback to original T+ 销货单*.xlsx 现结 sheet ONLY for sales lacking a sealed snapshot
            # 3) Fallback to live sales_header + sales_settlement rows
            # Strictly exclude native RUNTIME_LEDGER sales (import_batch_id IS NULL and no IMPORTED import_record) so native sales can NEVER suppress historical T+ receipts.
            sales_sql = """
                SELECT h.id, h.number,
                       COALESCE(ac.after_values->'header'->>'business_date', h.business_date::text) AS business_date,
                       COALESCE(ac.after_values->'header'->>'customer_id', h.customer_id::text) AS customer_id,
                       CASE WHEN ac.id IS NOT NULL THEN ac.after_values->'header'->>'hall_id' ELSE h.hall_id::text END AS hall_id,
                       COALESCE(CASE WHEN ac.id IS NOT NULL THEN ac.after_values->'header'->>'note' ELSE h.note END, '') AS note,
                       h.created_at,
                       (ac.id IS NOT NULL) AS has_sealed_snapshot,
                       st.payment_account_id,
                       st.amt,
                       COALESCE((ac.after_values->'header'->>'net_due')::numeric, h.net_due) AS net_due
                FROM naijue_erp.sales_header h
                LEFT JOIN LATERAL (
                  SELECT ac.id, ac.after_values
                  FROM naijue_erp.operation_receipt op
                  JOIN naijue_erp.audit_change ac ON ac.operation_id = op.id
                  WHERE op.target_type = 'SALES' AND op.target_id = h.id AND op.action = 'MIGRATE_DOCUMENT'
                  ORDER BY op.id ASC
                  LIMIT 1
                ) ac ON true
                LEFT JOIN LATERAL (
                  SELECT (s->>'payment_account_id') AS payment_account_id,
                         CASE WHEN (s->>'direction') = 'REFUND' THEN -((s->>'amount')::numeric) ELSE ((s->>'amount')::numeric) END AS amt,
                         COALESCE((s->>'line_no')::int, 0) AS line_no
                  FROM jsonb_array_elements(COALESCE(ac.after_values->'settlements', '[]'::jsonb)) s
                  WHERE ac.id IS NOT NULL AND ((s->>'amount')::numeric) > 0
                  UNION ALL
                  SELECT ss.payment_account_id::text AS payment_account_id,
                         CASE WHEN ss.direction = 'REFUND' THEN -ss.amount ELSE ss.amount END AS amt,
                         ss.line_no
                  FROM naijue_erp.sales_settlement ss
                  WHERE ac.id IS NULL AND ss.sales_id = h.id AND ss.amount > 0
                ) st ON true
                WHERE h.status IN ('APPROVED', 'DRAFT', 'VOID')
                  AND (
                    EXISTS (
                      SELECT 1 FROM naijue_erp.import_record ir
                      WHERE ir.target_type = 'SALES_HEADER' AND ir.status = 'IMPORTED' AND ir.target_id = h.id
                    )
                    OR h.stock_basis = 'CUTOFF_HISTORY'
                    OR h.import_batch_id IS NOT NULL
                  )
                ORDER BY h.id, st.line_no
            """
            cur.execute(sales_sql)
            sales_grouped: dict[str, dict[str, Any]] = {}
            for row in cur.fetchall():
                sid, snum, bdate, cid, hid, snote, screated_at = row[0], row[1], row[2], row[3], row[4], row[5], row[6]
                if len(row) >= 11:
                    has_sealed, aid, amt, net_due = bool(row[7]), row[8], row[9], to_dec(row[10]) if row[10] is not None else None
                elif len(row) >= 10:
                    has_sealed, aid, amt, net_due = bool(row[7]), row[8], row[9], None
                else:
                    has_sealed, aid, amt, net_due = False, row[7], row[8], None
                sid_s = str(sid)
                entry = sales_grouped.get(sid_s)
                if entry is None:
                    snum_clean = clean_str(snum)
                    entry = {
                        "id": sid_s,
                        "number": snum_clean,
                        "business_date": str(bdate)[:10],
                        "customer_id": str(cid),
                        "hall_id": str(hid) if hid else None,
                        "note": clean_str(snote),
                        "created_ts": parse_excel_ts(screated_at),
                        "has_sealed": has_sealed,
                        "doc_total": net_due,
                        "settlements": [],
                    }
                    sales_grouped[sid_s] = entry
                if aid is not None and amt is not None and to_dec(amt) != 0:
                    entry["settlements"].append((str(aid), to_dec(amt)))

            # Load optional T+ 销货单*.xlsx creation timestamps; only inspect 现结 sheets for unique unsealed sales
            sales_num_counts = Counter(e["number"] for e in sales_grouped.values())
            sales_ts_by_num: dict[str, int] = {}
            raw_sales_xlsx_by_num: dict[str, dict[str, Any]] = {}
            ambiguous_xlsx_sales_nums: set[str] = set()
            unsealed_nums = {
                e["number"]
                for e in sales_grouped.values()
                if not e["has_sealed"] and sales_num_counts[e["number"]] == 1
            }
            if sales_grouped:
                for sf_str in sorted(glob.glob(str(self.data_dir / "**" / "销货单*.xlsx"), recursive=True)):
                    if Path(sf_str).name.startswith("~$"):
                        continue
                    sf_path = Path(sf_str)
                    has_sa_cash, sa_cash_by_num = (
                        read_cash_settlement_sheet(
                            sf_path,
                            ("收款金额", "现结金额", "实收金额", "金额"),
                            require_non_empty=False,
                        )
                        if unsealed_nums
                        else (False, {})
                    )
                    file_rows_by_num: dict[str, list[dict[str, Any]]] = defaultdict(list)
                    last_snum = ""
                    for srec in read_sheet_rows(sf_path, required_col_groups=(("单据编号",),)):
                        snum = clean_str(pick(srec, "单据编号"))
                        if snum:
                            last_snum = snum
                        elif last_snum and (
                            clean_str(pick(srec, "存货名称", "存货编码", "商品编码", "商品名称"))
                            or pick(srec, "含税金额", "价税合计", "折后金额", "金额") not in (None, "")
                        ):
                            snum = last_snum
                        if not snum:
                            continue
                        if snum not in sales_ts_by_num:
                            sts = parse_excel_ts(pick(srec, "创建时间"))
                            if sts is not None:
                                sales_ts_by_num[snum] = sts
                        if has_sa_cash and snum in unsealed_nums:
                            file_rows_by_num[snum].append(srec)
                    for snum, srows in file_rows_by_num.items():
                        if snum in raw_sales_xlsx_by_num:
                            ambiguous_xlsx_sales_nums.add(snum)
                            continue
                        shead = srows[0]
                        raw_hdr_tot = pick(shead, "应结金额", "应收金额", "总金额", "含税总金额")
                        if raw_hdr_tot is not None and clean_str(raw_hdr_tot) != "":
                            orig_doc_total: Decimal | None = to_dec(raw_hdr_tot)
                        elif any(any(k in r for k in ("含税金额", "价税合计", "折后金额", "金额")) for r in srows):
                            line_total = sum((to_dec(pick(r, "含税金额", "价税合计", "折后金额", "金额")) for r in srows), Decimal("0.00"))
                            order_disc = to_dec(pick(shead, "抹零", "抹零金额", "整单优惠", "优惠金额"))
                            orig_doc_total = line_total - order_disc
                        else:
                            orig_doc_total = None
                        raw_sales_xlsx_by_num[snum] = {
                            "raw_date": pick(shead, "单据日期"),
                            "raw_code": pick(shead, "结算客户编码", "客户编码"),
                            "raw_name": pick(shead, "结算客户", "客户"),
                            "raw_dept": pick(shead, "部门", "业务部门", "营业厅"),
                            "raw_note": clean_str(pick(shead, "备注", "表头备注")),
                            "header_cash": pick(shead, "现结金额", "实收金额", "收款金额"),
                            "raw_doc_total": orig_doc_total,
                            "cash_rows": sa_cash_by_num.get(snum, []),
                        }

            for entry in sales_grouped.values():
                if sales_num_counts[entry["number"]] == 1 and entry["number"] in sales_ts_by_num:
                    entry["created_ts"] = sales_ts_by_num[entry["number"]]
                if (
                    not entry["has_sealed"]
                    and sales_num_counts[entry["number"]] == 1
                    and entry["number"] in raw_sales_xlsx_by_num
                    and entry["number"] not in ambiguous_xlsx_sales_nums
                ):
                    xraw = raw_sales_xlsx_by_num[entry["number"]]
                    sa_settlements: list[tuple[str, Decimal]] = []
                    for xj in xraw["cash_rows"]:
                        samt = to_dec(pick(xj, "收款金额", "现结金额", "实收金额", "金额"))
                        if samt == 0:
                            continue
                        raw_sacc = pick(xj, "账号名称", "账号", "结算账户", "收款账户")
                        sacc = self.resolve_account(raw_sacc)
                        if not sacc:
                            raise ValueError(
                                f"销货单 {entry['number']} 现结页存在无法识别的资金账户: {raw_sacc!r} (收款金额={samt})"
                            )
                        sa_settlements.append((sacc, samt))
                    header_sa_cash = xraw.get("header_cash")
                    sa_cash_sum = sum((s[1] for s in sa_settlements), Decimal("0.00"))
                    if header_sa_cash is not None and clean_str(header_sa_cash) != "" and sa_cash_sum != to_dec(header_sa_cash):
                        raise ValueError(
                            f"销货单 {entry['number']} 主表现结金额 ({to_dec(header_sa_cash)}) 与现结页合计 ({sa_cash_sum}) 不一致，疑似现结页残缺，拒绝入账"
                        )
                    sa_bdate = parse_date(xraw["raw_date"])
                    if sa_bdate:
                        entry["business_date"] = sa_bdate
                    c_code = clean_str(xraw["raw_code"])
                    c_name = clean_str(xraw["raw_name"])
                    cid_hit = self.customers_by_code.get(c_code) if c_code else None
                    if not cid_hit and c_name:
                        chits = self.customers_by_name.get(c_name, [])
                        if len(chits) == 1:
                            cid_hit = chits[0]
                    if cid_hit:
                        entry["customer_id"] = cid_hit
                    sa_scope = self.resolve_scope(xraw["raw_dept"])
                    if sa_scope[0] == "HALL" and sa_scope[1]:
                        entry["hall_id"] = sa_scope[1]
                    entry["note"] = xraw["raw_note"]
                    if xraw.get("raw_doc_total") is not None:
                        entry["doc_total"] = xraw["raw_doc_total"]
                    entry["settlements"] = sa_settlements
                sig = settlement_signature(entry["settlements"])
                entry["sig"] = sig
                entry["cash_total"] = sum((s[1] for s in entry["settlements"]), Decimal("0.00"))
                if sig:
                    self.sales_docs_by_number[entry["number"]].append(entry)
                    self.sales_docs_by_sig[(entry["business_date"], entry["customer_id"], sig)].append(entry)
                elif entry["doc_total"] is not None and entry["doc_total"] != 0:
                    self.sales_docs_by_number[entry["number"]].append(entry)

            cur.execute("SELECT number, supplier_id, status, total_amount FROM naijue_erp.purchase_header")
            for num, sup_id, st, tot in cur.fetchall():
                key = (clean_str(num), str(sup_id))
                self.all_po_keys.add(key)
                if st == "APPROVED":
                    self.live_po_totals[key] = to_dec(tot)

            cur.execute(
                """
                SELECT DISTINCT ph.number,
                       COALESCE(ac.before_values->>'supplierId', ac.before_values->'header'->>'supplierId') AS prior_sup,
                       ph.supplier_id::text AS current_sup
                FROM naijue_erp.purchase_header ph
                JOIN naijue_erp.audit_change ac
                  ON ac.object_type = 'PURCHASE' AND ac.object_id = ph.id
                WHERE COALESCE(ac.before_values->>'supplierId', ac.before_values->'header'->>'supplierId') IS NOT NULL
                  AND COALESCE(ac.before_values->>'supplierId', ac.before_values->'header'->>'supplierId') <> ph.supplier_id::text
                """
            )
            for pnum, prior_sup, cur_sup in cur.fetchall():
                pn, ps, cs = clean_str(pnum), clean_str(prior_sup), clean_str(cur_sup)
                if pn and ps and cs:
                    self.reassigned_po_targets[(pn, ps)].add(cs)

            cur.execute("SELECT DISTINCT number FROM naijue_erp.finance_purchase_ap_bridge WHERE cash_paid_amount <> 0")
            for (pnum,) in cur.fetchall():
                pn = clean_str(pnum)
                if pn:
                    self.db_po_cash_nums.add(pn)

    def resolve_account(self, raw: Any) -> str | None:
        s = clean_str(raw)
        if not s:
            return None
        exact_hits = self.accounts_by_name.get(s, [])
        if len(exact_hits) == 1:
            return exact_hits[0]
        if len(exact_hits) > 1:
            raise ValueError(f"资金账户存在重名歧义: {s!r} (共 {len(exact_hits)} 个同名账户)")
        # Prefix match on leading digits (e.g. 30101 / 96110) - must be unique across all accounts
        m = re.match(r"^(\d{4,6})", s)
        if m:
            code = m.group(1)
            prefix_hits = [(name, aid) for name, aid in self.account_entries if name.startswith(code)]
            if len(prefix_hits) == 1:
                return prefix_hits[0][1]
            if len(prefix_hits) > 1:
                raise ValueError(f"资金账户前缀匹配存在歧义: {s!r} -> {[n for n, _ in prefix_hits]}")
        sub_hits = [(name, aid) for name, aid in self.account_entries if s in name or name in s]
        if len(sub_hits) == 1:
            return sub_hits[0][1]
        if len(sub_hits) > 1:
            raise ValueError(f"资金账户名称匹配存在歧义: {s!r} -> {[n for n, _ in sub_hits]}")
        return None

    def resolve_supplier(self, code_raw: Any, name_raw: Any) -> str | None:
        code = clean_str(code_raw)
        name = clean_str(name_raw)
        if code and code in self.suppliers_by_code:
            return self.suppliers_by_code[code]
        if name:
            hits = self.suppliers_by_name.get(name, [])
            if len(hits) == 1:
                return hits[0]
            if len(hits) > 1:
                raise ValueError(f"供应商名称存在重名歧义: {name!r} (共 {len(hits)} 条同名档案)，请补充供应商编码")
        return None

    def resolve_party(self, code_raw: Any, name_raw: Any, prefer: str = "CUSTOMER") -> tuple[str, str] | None:
        code = clean_str(code_raw)
        name = clean_str(name_raw)
        order = [("SUPPLIER", self.suppliers_by_code, self.suppliers_by_name), ("CUSTOMER", self.customers_by_code, self.customers_by_name)]
        if prefer == "CUSTOMER":
            order.reverse()
        # Pass 1: exact code match across BOTH tables; disambiguate overlapping code by exact name or fail closed
        if code:
            sup_id = self.suppliers_by_code.get(code)
            cust_id = self.customers_by_code.get(code)
            if sup_id and cust_id:
                sup_name = self.supplier_name_by_id.get(sup_id, "")
                cust_name = self.customer_name_by_id.get(cust_id, "")
                if name and name == cust_name and name != sup_name:
                    return ("CUSTOMER", cust_id)
                if name and name == sup_name and name != cust_name:
                    return ("SUPPLIER", sup_id)
                raise ValueError(
                    f"往来单位编码 {code!r} 同时存在于客户({cust_name!r})和供应商({sup_name!r})档案且无法按名称 {name!r} 唯一区分"
                )
            if sup_id:
                return ("SUPPLIER", sup_id)
            if cust_id:
                return ("CUSTOMER", cust_id)
        # Pass 2: exact unambiguous name match (preferred kind first)
        if name:
            for kind, _, by_name in order:
                hits = by_name.get(name, [])
                if len(hits) == 1:
                    return (kind, hits[0])
                if len(hits) > 1:
                    raise ValueError(f"往来单位名称存在重名歧义: {name!r} (类型={kind}, 共 {len(hits)} 条同名档案)，请补充往来单位编码")
        return None

    def resolve_scope(self, dept_raw: Any) -> tuple[str, str | None]:
        dept = clean_str(dept_raw)
        if not dept:
            return ("HQ", None)
        # Always check exact registered hall match before generic HQ/warehouse keyword heuristics
        if dept in self.halls:
            return ("HALL", self.halls[dept])
        if any(k in dept for k in ("财务", "总部", "行政", "公司", "总经办")):
            return ("HQ", None)
        if any(k in dept for k in ("多立方", "总仓", "仓库")):
            return ("WAREHOUSE", None)
        sub_hits = [(hname, hid) for hname, hid in self.halls.items() if dept in hname or hname in dept]
        if len(sub_hits) == 1:
            return ("HALL", sub_hits[0][1])
        return ("HQ", None)

    def resolve_category(self, kind: str, code_raw: str, name_raw: str) -> str | None:
        code = clean_str(code_raw)
        name = clean_str(name_raw)
        if code and (kind, code) in self.categories_by_code:
            return self.categories_by_code[(kind, code)]
        if name:
            hits = self.categories_by_name.get((kind, name), [])
            if len(hits) == 1:
                return hits[0]
            if len(hits) > 1:
                raise ValueError(f"收支项目名称存在重名歧义 ({kind}): {name!r} (共 {len(hits)} 项)，请补充项目编码")
        return None

    def ensure_category(self, kind: str, code: str, name: str, stat_group: str, include_in_profit: bool, description: str | None, enabled: bool) -> str:
        code = clean_str(code) or det_uuid("catcode", f"{kind}:{name}")[:8]
        name = clean_str(name) or code
        with self.conn.cursor() as cur:
            cur.execute("SELECT id FROM naijue_erp.finance_category WHERE kind = %s AND code = %s", (kind, code))
            row = cur.fetchone()
            if row:
                cid = str(row[0])
                preserve_expense_opt_out = kind == "EXPENSE" and include_in_profit is True
                cur.execute(
                    """UPDATE naijue_erp.finance_category
                       SET name = %s,
                           stat_group = %s,
                           include_in_profit = CASE WHEN %s THEN include_in_profit ELSE %s END,
                           description = COALESCE(%s, description),
                           enabled = %s,
                           version = version + 1
                       WHERE id = %s::uuid
                         AND (
                           name IS DISTINCT FROM %s
                           OR stat_group IS DISTINCT FROM %s
                           OR (NOT %s AND include_in_profit IS DISTINCT FROM %s)
                           OR description IS DISTINCT FROM COALESCE(%s, description)
                           OR enabled IS DISTINCT FROM %s
                         )""",
                    (
                        name, stat_group, preserve_expense_opt_out, include_in_profit, description, enabled, cid,
                        name, stat_group, preserve_expense_opt_out, include_in_profit, description, enabled,
                    ),
                )
            else:
                cid = det_uuid("finance_category", f"{kind}:{code}")
                cur.execute(
                    """INSERT INTO naijue_erp.finance_category (id, kind, code, name, parent_id, stat_group, include_in_profit, description, is_leaf, enabled, version)
                       VALUES (%s::uuid,%s,%s,%s,NULL,%s,%s,%s,true,%s,1)""",
                    (cid, kind, code, name, stat_group, include_in_profit, description, enabled),
                )
        prev_info = self.category_name_by_id.get(cid)
        if prev_info and prev_info != (kind, name):
            old_list = self.categories_by_name.get(prev_info)
            if old_list and cid in old_list:
                old_list.remove(cid)
        self.categories_by_code[(kind, code)] = cid
        if name and cid not in self.categories_by_name[(kind, name)]:
            self.categories_by_name[(kind, name)].append(cid)
        self.category_name_by_id[cid] = (kind, name)
        return cid

    def import_categories(self) -> None:
        # 1) Seed canonical ~25 enabled expense categories
        for code, cname, sg, desc in CANONICAL_EXPENSE_RULES:
            self.ensure_category("EXPENSE", code, cname, sg, True, desc, True)
            self.stats["canonical_expense_categories"] += 1

        # 2) Import T+ 费用.xlsx (legacy codes enabled=false unless canonical)
        exp_file = find_file(self.data_dir, "费用.xlsx")
        if exp_file:
            exp_cat_rows = read_sheet_rows(exp_file, required_col_groups=(("编码", "费用编码"), ("名称", "费用名称")))
            assert_has_any_column(exp_cat_rows, ("编码", "费用编码"), exp_file.name)
            assert_has_any_column(exp_cat_rows, ("名称", "费用名称"), exp_file.name)
            for rec in exp_cat_rows:
                code = clean_str(pick(rec, "编码", "费用编码"))
                name = clean_str(pick(rec, "名称", "费用名称"))
                if not code or not name:
                    continue
                if code in CANONICAL_CODES:
                    continue
                self.ensure_category("EXPENSE", code, name, guess_stat_group(name), True, "原 T+ 历史费用项目", False)
                self.stats["legacy_expense_categories"] += 1

        # 3) Import T+ 收入.xlsx (all 5 enabled; 004 贷款 include_in_profit=false)
        inc_file = find_file(self.data_dir, "收入.xlsx")
        if inc_file:
            inc_cat_rows = read_sheet_rows(inc_file, required_col_groups=(("编码", "收入编码"), ("名称", "收入名称")))
            assert_has_any_column(inc_cat_rows, ("编码", "收入编码"), inc_file.name)
            assert_has_any_column(inc_cat_rows, ("名称", "收入名称"), inc_file.name)
            for rec in inc_cat_rows:
                code = clean_str(pick(rec, "编码", "收入编码"))
                name = clean_str(pick(rec, "名称", "收入名称"))
                if not code or not name:
                    continue
                in_profit = "贷款" not in name and code != "004"
                self.ensure_category("INCOME", code, name, "INCOME_OTHER", in_profit, None if in_profit else "银行贷款借还（自动排除出经营利润表）", True)
                self.stats["income_categories"] += 1

    def import_openings(self) -> None:
        root = self.opening_dir or self.data_dir
        fund_file = find_file(root, "*现金银行*期初*.xlsx", "*账号期初*.xlsx")
        if fund_file:
            fund_totals: dict[str, tuple[str, Decimal]] = {}
            blank_fund_accounts: set[str] = set()
            parsed_fund_sheets = 0
            for sheet_name, rows in read_all_sheets(fund_file):
                if not rows:
                    continue
                assert_has_any_column(rows, ("期初余额", "余额", "金额"), f"{fund_file.name}[{sheet_name}]")
                parsed_fund_sheets += 1
                for rec in rows:
                    raw_acc = pick(rec, "账号名称", "账号", "账户名称", "结算账户")
                    raw_amt = pick(rec, "期初余额", "余额", "金额")
                    if raw_amt is None or clean_str(raw_amt) == "":
                        if clean_str(raw_acc):
                            blank_acc = self.resolve_account(raw_acc)
                            if not blank_acc:
                                raise ValueError(
                                    f"资金期初余额存在留空金额且无法识别的账户: {raw_acc!r}，中止重导以防误删更名账户原有期初余额"
                                )
                            blank_fund_accounts.add(blank_acc)
                        continue
                    amt = to_dec(raw_amt)
                    raw_bdate = pick(rec, "期初日期", "日期")
                    if not clean_str(raw_acc) and amt == 0:
                        continue
                    if clean_str(raw_bdate):
                        bdate = parse_date(raw_bdate)
                        if not bdate:
                            raise ValueError(f"资金期初余额存在无法解析的期初日期: {raw_bdate!r} (账户={raw_acc!r}, 金额={amt})")
                    else:
                        bdate = "2024-07-01"
                    acc_id = self.resolve_account(raw_acc)
                    if not acc_id:
                        if clean_str(raw_acc) or amt != 0:
                            raise ValueError(
                                f"资金期初余额存在无法识别的账户: {raw_acc!r} (金额={amt})，中止重导以防误删更名账户原有期初余额"
                            )
                        continue
                    if acc_id in fund_totals:
                        prev_date, prev_amt = fund_totals[acc_id]
                        if prev_date != bdate and prev_amt != 0 and amt != 0:
                            raise ValueError(f"资金期初余额存在同一账户不同期初日期冲突: {raw_acc!r} ({prev_date} vs {bdate})，拒绝回溯合并")
                        eff_date = bdate if prev_amt == 0 else prev_date
                        fund_totals[acc_id] = (eff_date, prev_amt + amt)
                    else:
                        fund_totals[acc_id] = (bdate, amt)
            if parsed_fund_sheets == 0 or not fund_totals:
                raise ValueError(f"资金期初余额工作簿 {fund_file.name} 未解析出任何有效账户期初余额，拒绝清空已有资金期初余额")
            ambiguous_fund = set(fund_totals.keys()) & blank_fund_accounts
            if ambiguous_fund:
                raise ValueError(
                    f"资金期初余额工作簿 {fund_file.name} 中同一账户同时存在有效余额行与留空余额行，请补全金额或明确填 0 后再导入"
                )
            for acc_id, (bdate, amt) in fund_totals.items():
                with self.conn.cursor() as cur:
                    cur.execute(
                        """INSERT INTO naijue_erp.finance_opening_fund (payment_account_id, opening_date, amount, note)
                           VALUES (%s::uuid, %s::date, %s::numeric, 'T+ 期初资金余额')
                           ON CONFLICT (payment_account_id) DO UPDATE SET opening_date = EXCLUDED.opening_date, amount = EXCLUDED.amount, note = EXCLUDED.note""",
                        (acc_id, bdate, amt),
                    )
                self.stats["opening_fund"] += 1
            keep_fund_ids = list(set(fund_totals.keys()) | blank_fund_accounts)
            with self.conn.cursor() as cur:
                cur.execute(
                    "DELETE FROM naijue_erp.finance_opening_fund WHERE note = 'T+ 期初资金余额' AND NOT (payment_account_id = ANY(%s::uuid[]))",
                    (keep_fund_ids,),
                )
                self.stats["deleted_stale_opening_fund"] += cur.rowcount

        party_file = find_file(root, "*往来*期初*.xlsx", "*应收应付期初*.xlsx")
        if party_file:
            party_totals: dict[tuple[str, str], tuple[str, Decimal]] = {}
            blank_parties: set[tuple[str, str]] = set()
            combined_sheet_parties: set[tuple[str, str]] = set()
            detail_sheet_parties: set[tuple[str, str]] = set()
            saw_ar_sheet = False
            saw_ap_sheet = False
            saw_combined_sheet = False
            parsed_party_sheets = 0
            ar_only_cols = ("应收余额", "期初应收", "应收账款", "期初收入单", "其它应收", "其他应收", "预收账款")
            ap_only_cols = ("应付余额", "期初应付", "应付账款", "期初费用单", "其它应付", "其他应付", "预付账款")
            for sheet_name, rows in read_all_sheets(party_file):
                if not rows:
                    continue
                sheet_cols = set(rows[0].keys())
                title_ar = "应收" in sheet_name and "应付" not in sheet_name
                title_ap = "应付" in sheet_name and "应收" not in sheet_name
                title_combined = "往来" in sheet_name or ("应收" in sheet_name and "应付" in sheet_name)
                has_ar_cols = any(c in sheet_cols for c in ar_only_cols)
                has_ap_cols = any(c in sheet_cols for c in ap_only_cols)
                has_net_cols = "净应收" in sheet_cols
                if has_net_cols or (has_ar_cols and has_ap_cols) or (title_combined and not title_ar and not title_ap and "期初余额" in sheet_cols):
                    is_ar_sheet, is_ap_sheet = False, False
                elif (title_ar and not has_ap_cols) or (not title_ar and not title_ap and has_ar_cols and not has_ap_cols):
                    is_ar_sheet, is_ap_sheet = True, False
                elif (title_ap and not has_ar_cols) or (not title_ar and not title_ap and has_ap_cols and not has_ar_cols):
                    is_ar_sheet, is_ap_sheet = False, True
                else:
                    raise ValueError(
                        f"往来期初余额工作簿 {party_file.name}[{sheet_name}] 无法从列头与页签名确认应收/应付口径，拒绝导入"
                    )
                if is_ar_sheet:
                    assert_has_any_column(
                        rows,
                        ("期初余额", *ar_only_cols),
                        f"{party_file.name}[{sheet_name}]",
                    )
                elif is_ap_sheet:
                    assert_has_any_column(
                        rows,
                        ("期初余额", *ap_only_cols),
                        f"{party_file.name}[{sheet_name}]",
                    )
                else:
                    assert_has_any_column(
                        rows,
                        ("期初余额", "净应收", *ar_only_cols, *ap_only_cols),
                        f"{party_file.name}[{sheet_name}]",
                    )
                prefer = "SUPPLIER" if is_ap_sheet else "CUSTOMER"
                sheet_valid_rows = 0
                for rec in rows:
                    code_raw = pick(rec, "结算客户编码", "客户编码", "供应商编码", "往来单位编码", "编码")
                    name_raw = pick(rec, "结算客户", "客户", "供应商", "往来单位", "往来单位名称", "名称")
                    if is_ar_sheet:
                        bal_cells = [pick(rec, c) for c in ("期初余额", *ar_only_cols)]
                        if not any(v is not None and clean_str(v) != "" for v in bal_cells):
                            if clean_str(code_raw) or clean_str(name_raw):
                                blank_party = self.resolve_party(code_raw, name_raw, prefer=prefer)
                                if not blank_party:
                                    raise ValueError(
                                        f"往来期初余额 [{sheet_name}] 存在留空金额且无法识别的往来单位: code={code_raw!r}, name={name_raw!r}，中止重导以防误删更名单位原有期初余额"
                                    )
                                blank_parties.add(blank_party)
                            continue
                        bal_raw = pick(rec, "期初余额", "应收余额", "期初应收")
                        if bal_raw is not None and clean_str(bal_raw) != "":
                            net_delta = to_dec(bal_raw)
                        else:
                            net_delta = (
                                to_dec(pick(rec, "应收账款"))
                                + to_dec(pick(rec, "期初收入单"))
                                + to_dec(pick(rec, "其它应收", "其他应收"))
                                - to_dec(pick(rec, "预收账款"))
                            )
                    elif is_ap_sheet:
                        bal_cells = [pick(rec, c) for c in ("期初余额", *ap_only_cols)]
                        if not any(v is not None and clean_str(v) != "" for v in bal_cells):
                            if clean_str(code_raw) or clean_str(name_raw):
                                blank_party = self.resolve_party(code_raw, name_raw, prefer=prefer)
                                if not blank_party:
                                    raise ValueError(
                                        f"往来期初余额 [{sheet_name}] 存在留空金额且无法识别的往来单位: code={code_raw!r}, name={name_raw!r}，中止重导以防误删更名单位原有期初余额"
                                    )
                                blank_parties.add(blank_party)
                            continue
                        bal_raw = pick(rec, "期初余额", "应付余额", "期初应付")
                        if bal_raw is not None and clean_str(bal_raw) != "":
                            net_delta = -to_dec(bal_raw)
                        else:
                            net_delta = -(
                                to_dec(pick(rec, "应付账款"))
                                + to_dec(pick(rec, "期初费用单"))
                                + to_dec(pick(rec, "其它应付", "其他应付"))
                                - to_dec(pick(rec, "预付账款"))
                            )
                    else:
                        bal_cells = [pick(rec, c) for c in ("期初余额", "净应收", *ar_only_cols, *ap_only_cols)]
                        if not any(v is not None and clean_str(v) != "" for v in bal_cells):
                            if clean_str(code_raw) or clean_str(name_raw):
                                blank_party = self.resolve_party(code_raw, name_raw, prefer=prefer)
                                if not blank_party:
                                    raise ValueError(
                                        f"往来期初余额 [{sheet_name}] 存在留空金额且无法识别的往来单位: code={code_raw!r}, name={name_raw!r}，中止重导以防误删更名单位原有期初余额"
                                    )
                                blank_parties.add(blank_party)
                            continue
                        direct_net_raw = pick(rec, "净应收", "期初余额")
                        has_direct_net = direct_net_raw is not None and clean_str(direct_net_raw) != ""
                        has_ar_val = any(pick(rec, c) is not None and clean_str(pick(rec, c)) != "" for c in ar_only_cols)
                        has_ap_val = any(pick(rec, c) is not None and clean_str(pick(rec, c)) != "" for c in ap_only_cols)
                        if not has_direct_net and not (has_ar_val and has_ap_val):
                            raise ValueError(
                                f"往来期初合并表 [{sheet_name}] 存在缺少净应收且未同时填写应收/应付双侧金额的行 (code={code_raw!r}, name={name_raw!r})，拒绝将缺失或留空一侧视作 0 覆盖净期初余额，请补全净应收或显式填写双侧金额"
                            )
                        ar_bal = pick(rec, "应收余额", "期初应收")
                        ar = (
                            to_dec(ar_bal)
                            if ar_bal is not None and clean_str(ar_bal) != ""
                            else (
                                to_dec(pick(rec, "应收账款"))
                                + to_dec(pick(rec, "期初收入单"))
                                + to_dec(pick(rec, "其它应收", "其他应收"))
                                - to_dec(pick(rec, "预收账款"))
                            )
                        )
                        ap_bal = pick(rec, "应付余额", "期初应付")
                        ap = (
                            to_dec(ap_bal)
                            if ap_bal is not None and clean_str(ap_bal) != ""
                            else (
                                to_dec(pick(rec, "应付账款"))
                                + to_dec(pick(rec, "期初费用单"))
                                + to_dec(pick(rec, "其它应付", "其他应付"))
                                - to_dec(pick(rec, "预付账款"))
                            )
                        )
                        if has_direct_net:
                            direct_net = to_dec(direct_net_raw)
                            if has_ar_val and has_ap_val and (ar - ap) != direct_net:
                                raise ValueError(
                                    f"往来期初合并表 [{sheet_name}] 同时填写净应收 ({direct_net}) 与应收/应付明细 ({ar} - {ap}) 但不一致 (code={code_raw!r}, name={name_raw!r})"
                                )
                            net_delta = direct_net
                        else:
                            net_delta = ar - ap
                    if not clean_str(code_raw) and not clean_str(name_raw) and net_delta == 0:
                        continue
                    party = self.resolve_party(code_raw, name_raw, prefer=prefer)
                    if not party:
                        if clean_str(code_raw) or clean_str(name_raw) or net_delta != 0:
                            raise ValueError(
                                f"往来期初余额 [{sheet_name}] 存在无法识别的往来单位: code={code_raw!r}, name={name_raw!r} (净额={net_delta})，中止重导以防误删更名单位原有期初余额"
                            )
                        continue
                    if is_ar_sheet or is_ap_sheet:
                        detail_sheet_parties.add(party)
                    else:
                        combined_sheet_parties.add(party)
                    raw_bdate = pick(rec, "期初日期", "日期")
                    if clean_str(raw_bdate):
                        bdate = parse_date(raw_bdate)
                        if not bdate:
                            raise ValueError(f"往来期初余额 [{sheet_name}] 存在无法解析的期初日期: {raw_bdate!r} (往来={party}, 净额={net_delta})")
                    else:
                        bdate = "2024-07-01"
                    if party in party_totals:
                        prev_date, prev_net = party_totals[party]
                        if prev_date != bdate and prev_net != 0 and net_delta != 0:
                            raise ValueError(f"往来期初余额存在同一往来单位不同期初日期冲突: {party} ({prev_date} vs {bdate})，拒绝回溯合并")
                        eff_date = bdate if prev_net == 0 else prev_date
                        party_totals[party] = (eff_date, prev_net + net_delta)
                    else:
                        party_totals[party] = (bdate, net_delta)
                    sheet_valid_rows += 1
                if sheet_valid_rows > 0:
                    parsed_party_sheets += 1
                    if is_ar_sheet:
                        saw_ar_sheet = True
                    elif is_ap_sheet:
                        saw_ap_sheet = True
                    else:
                        saw_combined_sheet = True
            if parsed_party_sheets == 0 or not party_totals:
                raise ValueError(f"往来期初余额工作簿 {party_file.name} 未解析出任何有效往来单位期初余额，拒绝清空已有往来期初余额")
            if saw_combined_sheet and (saw_ar_sheet or saw_ap_sheet):
                raise ValueError(
                    f"往来期初余额工作簿 {party_file.name} 同时混杂了合并期初页与应收/应付分项页，无法确保每个往来单位覆盖完整双边余额，请统一仅使用合并页或应收+应付分项页"
                )
            overlap_parties = combined_sheet_parties & detail_sheet_parties
            if overlap_parties:
                op0 = next(iter(sorted(overlap_parties)))
                raise ValueError(
                    f"往来期初余额工作簿 {party_file.name} 中往来单位 {op0[0]}:{op0[1]} 同时出现在合并期初页与应收/应付分项页中，拒绝重复累加，请只保留合并页或分项页之一"
                )
            ambiguous_parties = set(party_totals.keys()) & blank_parties
            if ambiguous_parties:
                ap0 = next(iter(sorted(ambiguous_parties)))
                raise ValueError(
                    f"往来期初余额工作簿 {party_file.name} 中往来单位 {ap0[0]}:{ap0[1]} 同时存在有效余额行与留空余额行（如应收有值而应付留空），拒绝单边覆盖净期初余额，请补全金额或明确填 0 后再导入"
                )
            is_full_party_opening = saw_combined_sheet or (saw_ar_sheet and saw_ap_sheet)
            opening_note = (
                "T+ 期初往来余额"
                if is_full_party_opening
                else ("T+ 期初应收余额" if saw_ar_sheet else "T+ 期初应付余额")
            )
            upsert_keys = [f"{pk}:{pid}" for pk, pid in party_totals.keys()]
            keep_keys = [f"{pk}:{pid}" for pk, pid in (set(party_totals.keys()) | blank_parties)]
            if not is_full_party_opening:
                opposite_note = "T+ 期初应付余额" if saw_ar_sheet else "T+ 期初应收余额"
                with self.conn.cursor() as cur:
                    cur.execute("SELECT 1 FROM naijue_erp.finance_opening_party WHERE note = 'T+ 期初往来余额' LIMIT 1")
                    if cur.fetchone() is not None:
                        raise ValueError(
                            "数据库中已存在全量往来期初余额 (T+ 期初往来余额)，禁止以单边应收/应付表重导覆盖或清理，请提供包含完整应收与应付的往来期初工作簿"
                        )
                    cur.execute(
                        """SELECT party_kind, party_id::text, note, net_receivable
                           FROM naijue_erp.finance_opening_party
                           WHERE (party_kind || ':' || party_id::text) = ANY(%s::text[])
                             AND note = %s""",
                        (upsert_keys, opposite_note),
                    )
                    conflicts = cur.fetchall()
                if conflicts:
                    c0 = conflicts[0]
                    raise ValueError(
                        f"往来期初单边导入冲突: 往来单位 {c0[0]}:{c0[1]} 已存在 {c0[2]!r} ({c0[3]})，单边重导会覆盖另一侧余额；请将应收与应付合并在同一份往来期初工作簿后再导入"
                    )
            for (pkind, pid), (bdate, net) in party_totals.items():
                with self.conn.cursor() as cur:
                    cur.execute(
                        """INSERT INTO naijue_erp.finance_opening_party (party_kind, party_id, opening_date, net_receivable, note)
                           VALUES (%s, %s::uuid, %s::date, %s::numeric, %s)
                           ON CONFLICT (party_kind, party_id) DO UPDATE SET opening_date = EXCLUDED.opening_date, net_receivable = EXCLUDED.net_receivable, note = EXCLUDED.note""",
                        (pkind, pid, bdate, net, opening_note),
                    )
                self.stats["opening_party"] += 1
            with self.conn.cursor() as cur:
                if is_full_party_opening:
                    cur.execute(
                        "DELETE FROM naijue_erp.finance_opening_party WHERE note IN ('T+ 期初往来余额', 'T+ 期初应收余额', 'T+ 期初应付余额') AND NOT ((party_kind || ':' || party_id::text) = ANY(%s::text[]))",
                        (keep_keys,),
                    )
                elif saw_ar_sheet:
                    cur.execute(
                        "DELETE FROM naijue_erp.finance_opening_party WHERE note = 'T+ 期初应收余额' AND NOT ((party_kind || ':' || party_id::text) = ANY(%s::text[]))",
                        (keep_keys,),
                    )
                elif saw_ap_sheet:
                    cur.execute(
                        "DELETE FROM naijue_erp.finance_opening_party WHERE note = 'T+ 期初应付余额' AND NOT ((party_kind || ':' || party_id::text) = ANY(%s::text[]))",
                        (keep_keys,),
                    )
                self.stats["deleted_stale_opening_party"] += cur.rowcount

    def reconcile_legacy_companions(
        self,
        base_keys: tuple[str, ...],
        *,
        supplier_id: str | None = None,
        po_num: str | None = None,
        wb_suppliers_for_num: set[str] | None = None,
    ) -> None:
        companions: list[tuple[str, str, bool]] = []
        seen_ids: set[str] = set()
        for bk in base_keys:
            for item in self.legacy_companions_by_base.get(bk, []):
                if item[0] not in seen_ids:
                    seen_ids.add(item[0])
                    companions.append(item)
        if not companions:
            return
        ids = [did for did, _num, _manual in companions]
        other_supplier_po_exists = (
            po_num is not None
            and supplier_id is not None
            and (
                any(pnum == po_num and psup != supplier_id for pnum, psup in self.all_po_keys)
                or any(s != supplier_id for s in (wb_suppliers_for_num or ()))
            )
        )
        retired_ids: set[str] = set()
        with self.conn.cursor() as cur:
            cur.execute(
                "SELECT id::text, number, version, importer_version, status, party_kind, party_id::text FROM naijue_erp.finance_document WHERE id = ANY(%s::uuid[]) FOR UPDATE",
                (ids,),
            )
            locked = cur.fetchall()
            scoped = []
            for did, num, ver, imp_ver, st, pkind, pid in locked:
                if po_num is not None:
                    if supplier_id is None:
                        continue
                    if pid is not None and pkind == "SUPPLIER" and pid != supplier_id:
                        if (po_num, pid) in self.all_po_keys or (wb_suppliers_for_num and pid in wb_suppliers_for_num):
                            continue
                        if str(st) != "VOID":
                            raise ValueError(
                                f"进货单 {po_num} 存在关联到其他历史供应商 ({pid}) 的旧版伴生单 {num}，与当前供应商 ({supplier_id}) 冲突，请先人工核查"
                            )
                        continue
                    if pkind == "CUSTOMER" and other_supplier_po_exists:
                        if str(st) != "VOID":
                            raise ValueError(
                                f"进货单 {po_num} 存在多供应商重号且含归属客户的旧版伴生单 {num}，无法唯一判定归属，中止重导并保留记录"
                            )
                        continue
                    if pid is None and other_supplier_po_exists:
                        if str(st) != "VOID":
                            raise ValueError(
                                f"进货单 {po_num} 存在多供应商重号且含无往来方的旧版伴生单 {num}，无法唯一判定归属，中止重导并保留记录"
                            )
                        continue
                scoped.append((did, num, int(ver), int(imp_ver), st))
            edited = [str(num) for _did, num, ver, imp_ver, st in scoped if ver != imp_ver and str(st) != "VOID"]
            if edited:
                raise ValueError(f"单据 {base_keys[0]} 存在人工修改过的旧版伴生单 {edited}，无法自动合并重导，请人工核查后处理")
            for did, _num, ver, imp_ver, _st in scoped:
                if ver == imp_ver:
                    cur.execute("DELETE FROM naijue_erp.finance_document WHERE id = %s::uuid AND version = importer_version", (did,))
                    self.stats["retired_legacy_companions"] += cur.rowcount
                    retired_ids.add(did)
        if po_num is None:
            for bk in base_keys:
                self.legacy_companions_by_base.pop(bk, None)
        elif retired_ids:
            for bk in base_keys:
                if bk in self.legacy_companions_by_base:
                    remaining = [item for item in self.legacy_companions_by_base[bk] if item[0] not in retired_ids]
                    if remaining:
                        self.legacy_companions_by_base[bk] = remaining
                    else:
                        del self.legacy_companions_by_base[bk]

    def retire_legacy_po_cash(
        self, po_num: str, supplier_id: str | None = None, wb_suppliers_for_num: set[str] | None = None
    ) -> None:
        if supplier_id is None:
            return
        self.reconcile_legacy_companions(
            (f"PS:{po_num}", f"PO:{po_num}", f"PO_CASH:{po_num}", f"CG:{po_num}"),
            supplier_id=supplier_id,
            po_num=po_num,
            wb_suppliers_for_num=wb_suppliers_for_num,
        )
        legacy_cash_docs = self.legacy_po_cash_by_num.get(po_num, [])
        if not legacy_cash_docs:
            return
        other_supplier_po_exists = any(
            pnum == po_num and psup != supplier_id for pnum, psup in self.all_po_keys
        ) or any(s != supplier_id for s in (wb_suppliers_for_num or ()))
        ids = [ldid for ldid, _lnum, _lmanual in legacy_cash_docs]
        retired_ids: set[str] = set()
        with self.conn.cursor() as cur:
            cur.execute(
                "SELECT id::text, number, version, importer_version, status, party_kind, party_id::text FROM naijue_erp.finance_document WHERE id = ANY(%s::uuid[]) FOR UPDATE",
                (ids,),
            )
            locked = cur.fetchall()
            scoped = []
            for ldid, lnum, lver, limp_ver, lst, pkind, pid in locked:
                if pid is not None and pkind == "SUPPLIER" and pid != supplier_id:
                    if (po_num, pid) in self.all_po_keys or (wb_suppliers_for_num and pid in wb_suppliers_for_num):
                        continue
                    if str(lst) != "VOID":
                        raise ValueError(
                            f"进货单 {po_num} 存在关联到其他历史供应商 ({pid}) 的旧版现结单 {lnum}，与当前供应商 ({supplier_id}) 冲突，请先人工核查"
                        )
                    continue
                if pkind == "CUSTOMER" and other_supplier_po_exists:
                    if str(lst) != "VOID":
                        raise ValueError(
                            f"进货单 {po_num} 存在多供应商重号且含归属客户的旧版现结单 {lnum}，无法唯一判定归属，中止重导并保留记录"
                        )
                    continue
                if pid is None and other_supplier_po_exists:
                    if str(lst) != "VOID":
                        raise ValueError(
                            f"进货单 {po_num} 存在多供应商重号且含无往来方的旧版关联单据 {lnum}，无法唯一判定归属，中止重导并保留记录"
                        )
                    continue
                scoped.append((ldid, lnum, int(lver), int(limp_ver), lst))
            edited = [str(lnum) for _ldid, lnum, lver, limp_ver, lst in scoped if lver != limp_ver and str(lst) != "VOID"]
            if edited:
                raise ValueError(f"进货单 {po_num} 存在人工修改过的旧版关联单据 {edited}，无法安全重导采购桥接")
            for ldid, _lnum, lver, limp_ver, _lst in scoped:
                if lver == limp_ver:
                    cur.execute("DELETE FROM naijue_erp.finance_document WHERE id = %s::uuid AND version = importer_version", (ldid,))
                    self.stats["retired_legacy_po_cash_docs"] += cur.rowcount
                    retired_ids.add(ldid)
        if retired_ids:
            remaining = [item for item in legacy_cash_docs if item[0] not in retired_ids]
            if remaining:
                self.legacy_po_cash_by_num[po_num] = remaining
            else:
                self.legacy_po_cash_by_num.pop(po_num, None)

    def delete_stale_if_unmodified(
        self,
        source_number: str,
        stat_key: str = "deleted_stale_unmodified",
        *,
        legacy_aliases: tuple[str, ...] = (),
        fail_if_active_manual_edit: bool = False,
    ) -> bool:
        all_keys = (source_number, *legacy_aliases)
        found_primaries: list[tuple[str, str, bool]] = []
        for k in all_keys:
            if k in self.existing_by_source:
                old_id, _old_num, old_manual = self.existing_by_source[k]
                found_primaries.append((k, old_id, old_manual))
        with self.conn.cursor() as cur:
            # Lock every primary row FOR UPDATE before checking version/status or retiring companions so concurrent edits cannot split a doc from its companion
            deletable_primaries: list[tuple[str, str]] = []
            had_void_manual = False
            for k, old_id, _old_manual in found_primaries:
                cur.execute("SELECT version, importer_version, status FROM naijue_erp.finance_document WHERE id = %s::uuid FOR UPDATE", (old_id,))
                row = cur.fetchone()
                if row is None:
                    continue
                if int(row[0]) != int(row[1]):
                    if fail_if_active_manual_edit and str(row[2]) != "VOID":
                        raise ValueError(
                            f"去重单据 {k} 已被人工修改 (version={row[0]}, importer_version={row[1]}, status={row[2]})，继续重导将与源单现结重复记账，请先人工核查或删除该单据"
                        )
                    if str(row[2]) == "VOID":
                        # Primary was manually voided; keep it untouched but still delete any active unmodified alias rows and retire legacy companions
                        had_void_manual = True
                        continue
                    self.stats["skipped_manual_edits"] += 1
                    return False
                deletable_primaries.append((k, old_id))
            self.reconcile_legacy_companions(all_keys)
            for k, old_id in deletable_primaries:
                cur.execute("DELETE FROM naijue_erp.finance_document WHERE id = %s::uuid AND version = importer_version", (old_id,))
                if cur.rowcount > 0:
                    del self.existing_by_source[k]
                    self.stats[stat_key] += 1
            if had_void_manual:
                self.stats["skipped_manual_edits"] += 1
        return not had_void_manual

    def assert_consistent_group_header(
        self,
        *,
        doc_label: str,
        rows: list[dict[str, Any]],
        head_date: str | None,
        head_party: tuple[str, str] | None = None,
        party_code_cols: tuple[str, ...] = (),
        party_name_cols: tuple[str, ...] = (),
        prefer: str = "CUSTOMER",
        supplier_only: bool = False,
    ) -> None:
        for r in rows[1:]:
            raw_dt = pick(r, "单据日期")
            if clean_str(raw_dt):
                r_date = parse_date(raw_dt)
                if r_date != head_date:
                    raise ValueError(f"{doc_label} 多行明细存在单据日期冲突 ({head_date!r} vs {raw_dt!r})，拒绝合并入账")
            if party_code_cols or party_name_cols:
                rc = pick(r, *party_code_cols) if party_code_cols else None
                rn = pick(r, *party_name_cols) if party_name_cols else None
                if clean_str(rc) or clean_str(rn):
                    if supplier_only:
                        sid = self.resolve_supplier(rc, rn)
                        r_party = ("SUPPLIER", sid) if sid else None
                    else:
                        r_party = self.resolve_party(rc, rn, prefer=prefer)
                    if r_party != head_party:
                        raise ValueError(
                            f"{doc_label} 多行明细存在往来单位冲突 ({head_party!r} vs code={rc!r}, name={rn!r})，拒绝合并入账"
                        )

    def allocate_doc_id_and_number(
        self, doc_kind: str, business_date: str, source_number: str, legacy_aliases: tuple[str, ...] = ()
    ) -> tuple[str, str] | None:
        matches: list[tuple[str, str, str, bool]] = []
        seen_ids: set[str] = set()
        for key in (source_number, *legacy_aliases):
            if key in self.existing_by_source:
                did, num, is_manual = self.existing_by_source[key]
                if did not in seen_ids:
                    seen_ids.add(did)
                    matches.append((key, did, num, is_manual))
        if matches:
            # If both canonical and legacy alias rows coexist in DB, keep the manually edited / canonical primary and schedule duplicates for companion retirement
            matches.sort(key=lambda m: (1 if m[3] else 0, 1 if m[0] == source_number else 0), reverse=True)
            primary_key, did, num, is_manual = matches[0]
            for extra_key, extra_id, extra_num, extra_manual in matches[1:]:
                self.legacy_companions_by_base[source_number].append((extra_id, extra_num, extra_manual))
                self.existing_by_source.pop(extra_key, None)
            if is_manual:
                if matches[1:]:
                    raise ValueError(f"单据 {source_number} 同时存在人工修改过的主单与重复旧键单据，请人工核查清理")
                self.stats["skipped_manual_edits"] += 1
                return None
            if primary_key != source_number:
                self.existing_by_source[source_number] = (did, num, is_manual)
                self.existing_by_source.pop(primary_key, None)
            return (did, num)
        prefix = {"EXPENSE": "ZC", "PAYMENT": "ZC", "RECEIPT": "SK", "OTHER_INCOME": "SK", "ACCOUNT_TRANSFER": "ZZ", "PARTY_ADJUST": "QZ"}[doc_kind]
        with self.conn.cursor() as cur:
            cur.execute("SELECT nextval('naijue_erp.finance_document_number_seq')::bigint")
            seq = int(cur.fetchone()[0])
        did = det_uuid("finance_document", source_number)
        num = f"{prefix}-{business_date[:7]}-{seq:04d}"
        self.existing_by_source[source_number] = (did, num, False)
        return (did, num)

    def upsert_document(
        self,
        *,
        source_number: str,
        legacy_aliases: tuple[str, ...] = (),
        doc_kind: str,
        business_date: str,
        total_amount: Decimal,
        discount_amount: Decimal = Decimal("0.00"),
        party: tuple[str, str] | None = None,
        adjust_direction: str | None = None,
        scope: tuple[str, str | None] = (None, None),  # type: ignore[assignment]
        from_account_id: str | None = None,
        to_account_id: str | None = None,
        exclude_from_profit: bool = False,
        note: str | None = None,
        creator: str | None = None,
        lines: list[tuple[str, Decimal, str | None]] | None = None,
        settlements: list[tuple[str, Decimal]] | None = None,
    ) -> bool:
        if total_amount == 0:
            self.delete_stale_if_unmodified(source_number, "deleted_zero_source", legacy_aliases=legacy_aliases)
            self.stats["skipped_zero"] += 1
            return False
        if total_amount < 0:
            discount_amount = Decimal("0.00")
        alloc = self.allocate_doc_id_and_number(doc_kind, business_date, source_number, legacy_aliases=legacy_aliases)
        if alloc is None:
            return False
        doc_id, doc_number = alloc
        party_kind, party_id = party if party else (None, None)
        scope_kind, hall_id = scope if doc_kind == "EXPENSE" else (None, None)

        with self.conn.cursor() as cur:
            # Lock primary doc FOR UPDATE before checking version and retiring legacy companions to eliminate TOCTOU race with concurrent online edits
            cur.execute("SELECT version, importer_version FROM naijue_erp.finance_document WHERE id = %s::uuid FOR UPDATE", (doc_id,))
            existing_row = cur.fetchone()
            if existing_row is not None and int(existing_row[0]) != int(existing_row[1]):
                self.stats["skipped_manual_edits"] += 1
                return False
            self.reconcile_legacy_companions((source_number, *legacy_aliases))
            cur.execute(
                """INSERT INTO naijue_erp.finance_document (
                     id, number, doc_kind, business_date, status, party_kind, party_id, adjust_direction,
                     scope_kind, hall_id, from_account_id, to_account_id, from_payment_method_id, to_payment_method_id, total_amount, discount_amount,
                     exclude_from_profit, include_in_profit, note, origin_kind, source_number, source_creator_name,
                     approved_at, version, importer_version
                   ) VALUES (
                     %s::uuid,%s,%s,%s::date,'APPROVED',%s,%s::uuid,%s,
                     %s,%s::uuid,%s::uuid,%s::uuid,
                     (SELECT payment_method_id FROM naijue_erp.payment_account WHERE id = %s::uuid),
                     (SELECT payment_method_id FROM naijue_erp.payment_account WHERE id = %s::uuid),
                     %s::numeric,%s::numeric,
                     %s,%s,%s,'TPLUS_HISTORY',%s,%s,now(),1,1
                   )
                   ON CONFLICT (id) DO UPDATE SET
                     doc_kind = EXCLUDED.doc_kind,
                     business_date = EXCLUDED.business_date,
                     party_kind = EXCLUDED.party_kind,
                     party_id = EXCLUDED.party_id,
                     adjust_direction = EXCLUDED.adjust_direction,
                     scope_kind = EXCLUDED.scope_kind,
                     hall_id = EXCLUDED.hall_id,
                     from_account_id = EXCLUDED.from_account_id,
                     to_account_id = EXCLUDED.to_account_id,
                     from_payment_method_id = CASE
                       WHEN naijue_erp.finance_document.from_account_id IS NOT DISTINCT FROM EXCLUDED.from_account_id
                         AND naijue_erp.finance_document.from_payment_method_id IS NOT NULL
                       THEN naijue_erp.finance_document.from_payment_method_id
                       ELSE EXCLUDED.from_payment_method_id
                     END,
                     to_payment_method_id = CASE
                       WHEN naijue_erp.finance_document.to_account_id IS NOT DISTINCT FROM EXCLUDED.to_account_id
                         AND naijue_erp.finance_document.to_payment_method_id IS NOT NULL
                       THEN naijue_erp.finance_document.to_payment_method_id
                       ELSE EXCLUDED.to_payment_method_id
                     END,
                     total_amount = EXCLUDED.total_amount,
                     discount_amount = EXCLUDED.discount_amount,
                     exclude_from_profit = EXCLUDED.exclude_from_profit,
                     include_in_profit = EXCLUDED.include_in_profit,
                     note = EXCLUDED.note,
                     source_number = EXCLUDED.source_number,
                     source_creator_name = EXCLUDED.source_creator_name,
                     updated_at = now(),
                     version = naijue_erp.finance_document.version + 1,
                     importer_version = naijue_erp.finance_document.version + 1
                   WHERE naijue_erp.finance_document.version = naijue_erp.finance_document.importer_version
                   RETURNING id""",
                (
                    doc_id, doc_number, doc_kind, business_date, party_kind, party_id, adjust_direction,
                    scope_kind, hall_id, from_account_id, to_account_id, from_account_id, to_account_id, total_amount, discount_amount,
                    exclude_from_profit,
                    doc_kind == "PARTY_ADJUST" and (source_number.endswith(("-DISC", ":DISC")) or source_number.startswith(("FK:", "SK:", "FK-", "SK-"))),
                    note, source_number, creator,
                ),
            )
            if cur.fetchone() is None:
                # Document was concurrently edited (version != importer_version); never touch its lines or settlements
                self.stats["skipped_manual_edits"] += 1
                return False
            cur.execute("DELETE FROM naijue_erp.finance_document_line WHERE document_id = %s::uuid", (doc_id,))
            cur.execute(
                "SELECT line_no, payment_account_id::text, payment_method_id::text FROM naijue_erp.finance_document_settlement WHERE document_id = %s::uuid ORDER BY line_no",
                (doc_id,),
            )
            prior_rows = [(r[0], r[1], r[2]) for r in cur.fetchall() if r[2] is not None]
            prior_exact = {(line_no, acc_id): method_id for line_no, acc_id, method_id in prior_rows}
            remaining_by_account: dict[str, list[str]] = defaultdict(list)
            for _line_no, acc_id, method_id in prior_rows:
                remaining_by_account[acc_id].append(method_id)
            cur.execute("DELETE FROM naijue_erp.finance_document_settlement WHERE document_id = %s::uuid", (doc_id,))
            for idx, (cat_id, amt, purpose) in enumerate(lines or [], start=1):
                if amt == 0:
                    continue
                cur.execute(
                    """INSERT INTO naijue_erp.finance_document_line (id, document_id, line_no, category_id, amount, purpose)
                       VALUES (%s::uuid,%s::uuid,%s,%s::uuid,%s::numeric,%s)""",
                    (det_uuid("line", f"{source_number}:{idx}"), doc_id, idx, cat_id, amt, purpose),
                )
            active_settlements = [(idx, acc_id, amt) for idx, (acc_id, amt) in enumerate(settlements or [], start=1) if amt != 0]
            resolved_methods: dict[int, str | None] = {}
            for idx, acc_id, _amt in active_settlements:
                acc_key = str(acc_id)
                exact = prior_exact.get((idx, acc_key))
                if exact is not None:
                    resolved_methods[idx] = exact
                    try:
                        remaining_by_account[acc_key].remove(exact)
                    except ValueError:
                        pass
            for idx, acc_id, amt in active_settlements:
                acc_key = str(acc_id)
                retained_method_id = resolved_methods.get(idx)
                if retained_method_id is None and remaining_by_account.get(acc_key):
                    retained_method_id = remaining_by_account[acc_key].pop(0)
                if retained_method_id is not None:
                    cur.execute(
                        """INSERT INTO naijue_erp.finance_document_settlement (id, document_id, line_no, payment_account_id, payment_method_id, amount)
                           VALUES (%s::uuid,%s::uuid,%s,%s::uuid,%s::uuid,%s::numeric)""",
                        (det_uuid("settle", f"{source_number}:{idx}"), doc_id, idx, acc_id, retained_method_id, amt),
                    )
                else:
                    cur.execute(
                        """INSERT INTO naijue_erp.finance_document_settlement (id, document_id, line_no, payment_account_id, payment_method_id, amount)
                           VALUES (%s::uuid,%s::uuid,%s,%s::uuid,(SELECT payment_method_id FROM naijue_erp.payment_account WHERE id = %s::uuid),%s::numeric)""",
                        (det_uuid("settle", f"{source_number}:{idx}"), doc_id, idx, acc_id, acc_id, amt),
                    )
        self.stats[f"imported_{doc_kind}"] += 1
        return True

    def import_expenses(self) -> None:
        fpath = find_file(self.data_dir, "费用单.xlsx")
        if not fpath:
            return
        has_cash_sheet, cash_by_num = read_cash_settlement_sheet(fpath, ("付款金额", "现结金额", "实付金额", "金额"))
        exp_rows = read_sheet_rows(fpath, required_col_groups=(("单据编号",), ("含税金额", "金额", "费用金额")))
        assert_has_any_column(exp_rows, ("含税金额", "金额", "费用金额"), fpath.name)
        grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for rec in exp_rows:
            num = clean_str(pick(rec, "单据编号"))
            if not num:
                row_amt = to_dec(pick(rec, "含税金额", "金额", "费用金额", "现结金额", "实付金额", "付款金额"))
                if row_amt != 0:
                    raise ValueError(f"费用单.xlsx 存在缺少单据编号的非零行 (金额={row_amt})")
                continue
            grouped[num].append(rec)
        for num, rows in grouped.items():
            self.imported_expense_nums.add(num)
            src_key = f"FY:{num}"
            head = rows[0]
            bdate = parse_date(pick(head, "单据日期"))
            scope = self.resolve_scope(pick(head, "部门", "业务部门", "营业厅"))
            party = self.resolve_party(pick(head, "往来单位编码"), pick(head, "往来单位"), prefer="SUPPLIER")
            self.assert_consistent_group_header(
                doc_label=f"费用单 {num}",
                rows=rows,
                head_date=bdate,
                head_party=party,
                party_code_cols=("往来单位编码",),
                party_name_cols=("往来单位",),
                prefer="SUPPLIER",
            )
            note = clean_str(pick(head, "备注", "表头备注")) or None
            creator = clean_str(pick(head, "制单人")) or None
            lines: list[tuple[str, Decimal, str | None]] = []
            for r in rows:
                amt = to_dec(pick(r, "含税金额", "金额", "费用金额"))
                if amt == 0:
                    continue
                cat_code = clean_str(pick(r, "费用编码", "费用项目编码"))
                cat_name = clean_str(pick(r, "费用名称", "费用项目"))
                cat_id = self.resolve_category("EXPENSE", cat_code, cat_name)
                if not cat_id:
                    cat_id = self.ensure_category("EXPENSE", cat_code or cat_name, cat_name or cat_code, guess_stat_group(cat_name), True, "导入自动补建", False)
                lines.append((cat_id, amt, clean_str(pick(r, "用途", "明细备注", "摘要")) or None))
            total = sum((l[1] for l in lines), Decimal("0.00"))
            settlements: list[tuple[str, Decimal]] = []
            if has_cash_sheet and cash_by_num.get(num):
                for xj in cash_by_num.get(num, []):
                    paid_amt = to_dec(pick(xj, "付款金额", "现结金额", "实付金额", "金额"))
                    if paid_amt == 0:
                        continue
                    raw_acc = pick(xj, "账号名称", "账号", "结算账户", "付款账户")
                    acc_id = self.resolve_account(raw_acc)
                    if not acc_id:
                        raise ValueError(f"费用单 {num} 现结页存在无法识别的资金账户: {raw_acc!r} (付款金额={paid_amt})")
                    settlements.append((acc_id, paid_amt))
                header_paid_raw = pick(head, "现结金额", "实付金额", "付款金额")
                if header_paid_raw is not None:
                    xj_paid_sum = sum((s[1] for s in settlements), Decimal("0.00"))
                    if xj_paid_sum != to_dec(header_paid_raw):
                        raise ValueError(
                            f"费用单 {num} 主表现结金额 ({to_dec(header_paid_raw)}) 与现结页合计 ({xj_paid_sum}) 不一致，疑似现结页残缺，拒绝入账"
                        )
            else:
                raw_acc = pick(head, "账号名称", "账号", "结算账户", "付款账户")
                acc_id = self.resolve_account(raw_acc)
                has_paid_col = any(k in head for k in ("现结金额", "实付金额", "付款金额"))
                paid = to_dec(pick(head, "现结金额", "实付金额", "付款金额"))
                if paid != 0 and not acc_id:
                    raise ValueError(f"费用单 {num} 存在无法识别的资金账户: {raw_acc!r} (现结金额={paid})")
                if acc_id and paid != 0:
                    settlements.append((acc_id, paid))
                elif not has_cash_sheet and acc_id and not has_paid_col and not party and total != 0:
                    settlements.append((acc_id, total))

            paid_sum = sum((s[1] for s in settlements), Decimal("0.00"))
            if total == 0:
                distinct_cats = {l[0] for l in lines if l[1] != 0}
                if len(distinct_cats) > 1:
                    raise ValueError(f"费用单 {num} 费用净额为零但跨 {len(distinct_cats)} 个不同费用项目，无法无损入账，请人工拆分")
                if not settlements:
                    self.delete_stale_if_unmodified(src_key, "deleted_zero_source", legacy_aliases=(f"BE:{num}",))
                    self.stats["skipped_zero"] += 1
                    continue
                if not bdate:
                    raise ValueError(f"费用单 {num} 存在非零现结流水但缺少有效单据日期")
                if paid_sum != 0:
                    raise ValueError(f"费用单 {num} 费用净额为零但现结净额非零 ({paid_sum})，无法无损入账，请人工核查")
                did_write = self._try_import_net_zero_transfer(
                    src_key=src_key,
                    legacy_aliases=(f"BE:{num}",),
                    doc_label=f"费用单 {num}",
                    bdate=bdate,
                    settlements=settlements,
                    is_receipt=False,
                    note=note,
                    creator=creator,
                )
                exp_btype = clean_str(pick(head, "业务类型"))
                has_erp_doc = did_write or (src_key in self.existing_by_source or f"BE:{num}" in self.existing_by_source)
                if exp_btype == "往来费用" and has_erp_doc and party and settlements:
                    dept_val = clean_str(pick(head, "部门", "业务部门", "营业厅"))
                    has_dept_col = any(k in head for k in ("部门", "业务部门", "营业厅"))
                    created_ts = parse_excel_ts(pick(head, "创建时间"))
                    sig = settlement_signature(settlements)
                    if sig:
                        entry = {
                            "id": f"FY:{num}", "number": num, "bdate": bdate,
                            "party_kind": party[0], "party_id": party[1], "sig": sig,
                            "dept": dept_val, "has_dept_col": has_dept_col, "note": note or "",
                            "created_ts": created_ts,
                            "doc_total": Decimal("0.00"), "cash_total": paid_sum,
                        }
                        self.expense_cash_docs_by_num[num].append(entry)
                        self.expense_cash_docs_by_sig[(bdate, party[0], party[1], sig)].append(entry)
                continue

            if not bdate:
                raise ValueError(f"费用单 {num} 存在非零费用 ({total}) 但缺少有效单据日期")

            if paid_sum != 0:
                same_sign = (total > 0 and paid_sum > 0) or (total < 0 and paid_sum < 0)
                if not same_sign or abs(paid_sum) > abs(total):
                    raise ValueError(f"费用单 {num} 实付金额 ({paid_sum}) 与费用总额 ({total}) 符号不一致或超额付款")
            if paid_sum != total and not party:
                raise ValueError(f"费用单 {num} 存在未付/挂账差额 (总额={total}, 实付={paid_sum})，但缺少可识别的往来单位")

            did_write = self.upsert_document(
                source_number=src_key,
                legacy_aliases=(f"BE:{num}",),
                doc_kind="EXPENSE",
                business_date=bdate,
                total_amount=total,
                party=party,
                scope=scope,
                note=note,
                creator=creator,
                lines=lines,
                settlements=settlements,
            )
            exp_btype = clean_str(pick(head, "业务类型"))
            has_erp_doc = did_write or (src_key in self.existing_by_source or f"BE:{num}" in self.existing_by_source)
            if exp_btype == "往来费用" and has_erp_doc and party:
                dept_val = clean_str(pick(head, "部门", "业务部门", "营业厅"))
                has_dept_col = any(k in head for k in ("部门", "业务部门", "营业厅"))
                created_ts = parse_excel_ts(pick(head, "创建时间"))
                sig = settlement_signature(settlements)
                if sig or total != 0:
                    entry = {
                        "id": f"FY:{num}", "number": num, "bdate": bdate,
                        "party_kind": party[0], "party_id": party[1], "sig": sig,
                        "dept": dept_val, "has_dept_col": has_dept_col, "note": note or "",
                        "created_ts": created_ts,
                        "doc_total": total, "cash_total": paid_sum,
                    }
                    self.expense_cash_docs_by_num[num].append(entry)
                    if sig:
                        self.expense_cash_docs_by_sig[(bdate, party[0], party[1], sig)].append(entry)
        if has_cash_sheet:
            orphans = [
                n for n, xj_rows in cash_by_num.items()
                if n not in grouped and any(to_dec(pick(r, "付款金额", "现结金额", "实付金额", "金额")) != 0 for r in xj_rows)
            ]
            if orphans:
                raise ValueError(f"费用单.xlsx 现结页存在无法匹配主表单据编号的非零付款行: {orphans[:5]}")

    def _try_import_net_zero_transfer(
        self,
        *,
        src_key: str,
        legacy_aliases: tuple[str, ...] = (),
        doc_label: str,
        bdate: str,
        settlements: list[tuple[str, Decimal]],
        discount_amount: Decimal = Decimal("0.00"),
        is_receipt: bool,
        note: str | None,
        creator: str | None,
    ) -> bool:
        if discount_amount != 0:
            raise ValueError(f"{doc_label} 净额为零且存在折让 ({discount_amount})，无法单笔转账无损入账，请人工核查")
        signs_by_acc: dict[str, set[int]] = defaultdict(set)
        by_acc: dict[str, Decimal] = defaultdict(lambda: Decimal("0.00"))
        for aid, amt in settlements:
            if amt == 0:
                continue
            signs_by_acc[aid].add(1 if amt > 0 else -1)
            by_acc[aid] += amt
        mixed_accs = [aid for aid, signs in signs_by_acc.items() if len(signs) > 1]
        if mixed_accs:
            raise ValueError(
                f"{doc_label} 净额为零但同一账户存在正负双向资金流水，单笔转账或净额跳过会抹除账户双边发生额，请人工核查拆分"
            )
        non_zero = [(aid, amt) for aid, amt in by_acc.items() if amt != 0]
        if not non_zero:
            deleted = self.delete_stale_if_unmodified(src_key, "deleted_zero_source", legacy_aliases=legacy_aliases)
            self.stats["skipped_zero"] += 1
            return deleted
        if len(non_zero) != 2:
            raise ValueError(f"{doc_label} 净额为零但涉及 {len(non_zero)} 个账户跨户资金变动，无法单笔转账无损入账，请人工核查拆分")
        (acc_a, amt_a), (acc_b, amt_b) = non_zero
        if amt_a + amt_b != 0:
            raise ValueError(f"{doc_label} 跨户净额不守恒: {amt_a} + {amt_b} != 0")
        pos_acc, neg_acc = (acc_a, acc_b) if amt_a > 0 else (acc_b, acc_a)
        transfer_amt = abs(amt_a)
        # PAYMENT/EXPENSE: +amount is cash OUT (from_account), -amount is cash IN (to_account)
        # RECEIPT/INCOME: +amount is cash IN (to_account), -amount is cash OUT (from_account)
        from_acc, to_acc = (neg_acc, pos_acc) if is_receipt else (pos_acc, neg_acc)
        return self.upsert_document(
            source_number=src_key,
            legacy_aliases=legacy_aliases,
            doc_kind="ACCOUNT_TRANSFER",
            business_date=bdate,
            total_amount=transfer_amt,
            from_account_id=from_acc,
            to_account_id=to_acc,
            note=note,
            creator=creator,
        )

    def import_payments(self) -> None:
        fpath = find_file(self.data_dir, "付款单.xlsx")
        if not fpath:
            return
        writeoffs_by_num = read_writeoff_sheet(fpath)
        pay_rows = read_sheet_rows(fpath, required_col_groups=(("单据编号",), ("付款金额", "实付金额", "金额")))
        assert_has_any_column(pay_rows, ("付款金额", "实付金额", "金额"), fpath.name)
        if any(clean_str(pick(r, "业务类型")) == "普通付款" for r in pay_rows):
            missing_deps = [fn for fn in ("费用单.xlsx", "进货单.xlsx") if find_file(self.data_dir, fn) is None]
            if missing_deps:
                raise ValueError(
                    f"付款单.xlsx 含「普通付款」记录，必须与 {missing_deps} 同目录联导才能准确执行源单镜像去重，拒绝单独导入以防重复记账"
                )
            empty_deps = []
            if not self.imported_expense_nums:
                empty_deps.append("费用单.xlsx")
            if not self.imported_po_nums:
                empty_deps.append("进货单.xlsx")
            if empty_deps:
                raise ValueError(
                    f"付款单.xlsx 含「普通付款」记录，但依赖源表 {empty_deps} 未解析出任何有效单据，拒绝在空源表下导入普通付款以防镜像重复记账"
                )
            db_expense_nums = {
                k.split(":", 1)[1]
                for k in (*self.existing_by_source.keys(), *self.legacy_companions_by_base.keys())
                if (k.startswith("FY:") or k.startswith("BE:")) and not k.endswith(":DISC")
            }
            missing_exp = sorted(db_expense_nums - self.imported_expense_nums)
            if missing_exp:
                raise ValueError(
                    f"费用单.xlsx 缺少库中已存在的 {len(missing_exp)} 笔历史费用单 (如 {missing_exp[:5]})，拒绝在残缺源表下导入普通付款以防镜像重复记账"
                )
            expected_po_nums = set(self.db_po_cash_nums) | set(self.legacy_po_cash_by_num.keys())
            for bk in self.legacy_companions_by_base.keys():
                if bk.startswith(("PS:", "PO:", "PO_CASH:", "CG:")):
                    expected_po_nums.add(bk.split(":", 1)[1])
            missing_po = sorted(expected_po_nums - self.imported_po_nums)
            if missing_po:
                raise ValueError(
                    f"进货单.xlsx 缺少库中已存在现结或旧版现结单的 {len(missing_po)} 笔历史进货单 (如 {missing_po[:5]})，拒绝在残缺源表下导入普通付款以防镜像重复记账"
                )
        grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for rec in pay_rows:
            num = clean_str(pick(rec, "单据编号"))
            if not num:
                row_amt = to_dec(pick(rec, "付款金额", "实付金额", "金额"))
                row_disc = to_dec(pick(rec, "折让", "折让金额", "抹零金额"))
                if row_amt != 0 or row_disc != 0:
                    raise ValueError(f"付款单.xlsx 存在缺少单据编号的非零行 (金额={row_amt}, 折让={row_disc})")
                continue
            grouped[num].append(rec)

        parsed_docs: list[dict[str, Any]] = []
        for num, rows in grouped.items():
            src_key = f"FK:{num}"
            head = rows[0]
            btype = clean_str(pick(head, "业务类型"))
            bdate = parse_date(pick(head, "单据日期"))
            raw_party_code = pick(head, "供应商编码", "往来单位编码")
            raw_party_name = pick(head, "供应商", "往来单位")
            party = self.resolve_party(raw_party_code, raw_party_name, prefer="SUPPLIER")
            self.assert_consistent_group_header(
                doc_label=f"付款单 {num}",
                rows=rows,
                head_date=bdate,
                head_party=party,
                party_code_cols=("供应商编码", "往来单位编码"),
                party_name_cols=("供应商", "往来单位"),
                prefer="SUPPLIER",
            )
            settlements: list[tuple[str, Decimal]] = []
            for r in rows:
                amt = to_dec(pick(r, "付款金额", "实付金额", "金额"))
                if amt == 0:
                    continue
                raw_acc = pick(r, "账号名称", "账号", "结算账户", "付款账户")
                acc_id = self.resolve_account(raw_acc)
                if not acc_id:
                    raise ValueError(f"付款单 {num} 存在无法识别的资金账户: {raw_acc!r} (金额={amt})")
                settlements.append((acc_id, amt))
            disc_raw = to_dec(pick(head, "折让", "折让金额", "抹零金额"))
            if not settlements:
                if disc_raw == 0:
                    if self.delete_stale_if_unmodified(src_key, "deleted_zero_source"):
                        self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)
                    self.stats["skipped_zero"] += 1
                    continue
                if not bdate:
                    raise ValueError(f"付款单 {num} 存在纯折让 ({disc_raw}) 但缺少有效单据日期")
                if not party:
                    raise ValueError(f"付款单 {num} 存在纯折让 ({disc_raw}) 但往来单位无法识别: code={raw_party_code!r}, name={raw_party_name!r}")
            else:
                if not bdate:
                    raise ValueError(f"付款单 {num} 存在非零付款但缺少有效单据日期")
                if not party:
                    raise ValueError(f"付款单 {num} 存在非零付款但往来单位无法识别: code={raw_party_code!r}, name={raw_party_name!r}")
            raw_explicit_refs: list[tuple[str | None, str]] = list(writeoffs_by_num.get(num, []))
            for ref_col, ref_kind in (
                ("进货单号", "PO"),
                ("采购订单号", "PO"),
                ("费用单号", "FY"),
                ("来源单号", None),
                ("关联单号", None),
                ("核销单号", None),
            ):
                rv = clean_str(head.get(ref_col))
                if rv:
                    raw_explicit_refs.append((ref_kind, rv))
            explicit_refs = merge_typed_refs(raw_explicit_refs)
            fk_dept = clean_str(pick(head, "部门", "业务部门", "营业厅"))
            fk_has_dept_col = any(k in head for k in ("部门", "业务部门", "营业厅"))
            fk_note = clean_str(pick(head, "备注", "摘要"))
            fk_btype_code = clean_str(pick(head, "业务类型编码"))
            fk_created_ts = parse_excel_ts(pick(head, "创建时间"))
            parsed_docs.append({
                "num": num,
                "src_key": src_key,
                "head": head,
                "btype": btype,
                "btype_code": fk_btype_code,
                "bdate": bdate,
                "party": party,
                "settlements": settlements,
                "disc_raw": disc_raw,
                "explicit_refs": explicit_refs,
                "fk_dept": fk_dept,
                "fk_has_dept_col": fk_has_dept_col,
                "fk_note": fk_note,
                "created_ts": fk_created_ts,
            })

        # Unified deterministic maximum-cardinality bipartite matching:
        # Explicit-reference docs (typed before untyped) are ordered first so they keep priority on ties,
        # while BFS augmenting paths can still reassign multi-candidate explicit refs when an unreferenced mirror needs one.
        def _pay_dept_matches(doc: dict[str, Any], cand: dict[str, Any]) -> bool:
            if not doc["fk_has_dept_col"]:
                return True
            if cand.get("live_scope") is not None:
                return self.resolve_scope(doc["fk_dept"]) == cand["live_scope"]
            if cand["has_dept_col"] and doc["fk_dept"] != cand["dept"]:
                return False
            return True

        pass1_pay_docs = sorted(
            [
                doc for doc in parsed_docs
                if doc["btype"] == "普通付款"
                and doc["disc_raw"] == 0
                and len(doc["explicit_refs"]) == 1
                and doc["explicit_refs"][0][0] in (None, "PO", "FY")
            ],
            key=lambda d: (0 if d["explicit_refs"][0][0] is not None else 1, d["num"]),
        )
        pass2_pay_docs = sorted(
            [
                doc for doc in parsed_docs
                if not doc["explicit_refs"]
                and doc["btype"] == "普通付款"
                and doc["btype_code"] == "35"
                and doc["disc_raw"] == 0
                and doc["created_ts"] is not None
            ],
            key=lambda d: (d["created_ts"], d["num"]),
        )
        def _collect_pay_cap_items(
            excluded_nums: set[str],
        ) -> tuple[list[tuple[dict[str, Any], str, Decimal, Decimal, list[dict[str, Any]]]], dict[str, Decimal]]:
            cap_rem: dict[str, Decimal] = {}
            cap_items: list[tuple[dict[str, Any], str, Decimal, Decimal, list[dict[str, Any]]]] = []
            for doc in parsed_docs:
                if (
                    doc["num"] in excluded_nums
                    or doc["btype"] != "普通付款"
                    or not doc["explicit_refs"]
                    or any(rk not in (None, "PO", "FY") for rk, _ in doc["explicit_refs"])
                ):
                    continue
                fk_cash = sum((s[1] for s in doc["settlements"]), Decimal("0.00"))
                disc_raw = doc["disc_raw"]
                if doc["settlements"]:
                    if fk_cash == 0 or (abs(fk_cash) >= OUTLIER_ABS_THRESHOLD and not self.include_outlier):
                        continue
                    dir_amt = fk_cash
                    eff = fk_cash + disc_raw
                    need_amt = max(abs(fk_cash), abs(eff)) if ((fk_cash > 0 and eff > 0) or (fk_cash < 0 and eff < 0)) else abs(fk_cash)
                else:
                    if disc_raw == 0:
                        continue
                    dir_amt = disc_raw
                    need_amt = abs(disc_raw)
                matched_by_id: dict[str, dict[str, Any]] = {}
                all_refs_bounded = True
                for ref_kind, ref_num in doc["explicit_refs"]:
                    if ref_kind == "PO":
                        ref_cands = self.purchase_cash_docs_by_num.get(ref_num, [])
                    elif ref_kind == "FY":
                        ref_cands = self.expense_cash_docs_by_num.get(ref_num, [])
                    else:
                        ref_cands = [*self.expense_cash_docs_by_num.get(ref_num, []), *self.purchase_cash_docs_by_num.get(ref_num, [])]
                    ref_matched = [
                        cand for cand in ref_cands
                        if _pay_dept_matches(doc, cand)
                        and cand["bdate"] == doc["bdate"]
                        and cand["party_kind"] == doc["party"][0]
                        and cand["party_id"] == doc["party"][1]
                        and _cand_matches_dir(cand, dir_amt)
                    ]
                    if not ref_matched or any(c.get("doc_total") is None for c in ref_matched):
                        all_refs_bounded = False
                        break
                    for cand in ref_matched:
                        matched_by_id[cand["id"]] = cand
                if not all_refs_bounded or not matched_by_id:
                    continue
                matched_cands = list(matched_by_id.values())
                for cand in matched_cands:
                    cid = cand["id"]
                    if cid not in cap_rem:
                        cap_rem[cid] = _cand_remaining_cap(cand)
                ref_label = ",".join(rn for _, rn in doc["explicit_refs"])
                cap_items.append((doc, ref_label, dir_amt, need_amt, matched_cands))
            return cap_items, cap_rem

        pay_pre_items, pay_pre_remaining = _collect_pay_cap_items(set())
        pay_excess_cand_ids = analyze_cap_flow(pay_pre_items, pay_pre_remaining)[1]

        def _pay_can_dedup_cand(doc: dict[str, Any], cand: dict[str, Any], *, is_pass1: bool) -> bool:
            if doc["created_ts"] is not None and cand["created_ts"] is not None and doc["created_ts"] < cand["created_ts"] - MIRROR_TS_BACKWARD_TOL_US:
                return False
            fk_cash = sum((s[1] for s in doc["settlements"]), Decimal("0.00"))
            c_tot = cand.get("doc_total")
            c_cash = cand.get("cash_total", Decimal("0.00"))
            if is_pass1 and (c_tot is None or abs(c_cash) + abs(fk_cash) > abs(c_tot)):
                return True
            if doc["fk_note"] != cand["note"]:
                return False
            if doc["btype_code"] and doc["btype_code"] != "35":
                return False
            if (
                cand["created_ts"] is not None
                and doc["created_ts"] is not None
                and -MIRROR_TS_BACKWARD_TOL_US <= (doc["created_ts"] - cand["created_ts"]) <= MIRROR_TS_WINDOW_US
            ):
                return True
            if is_pass1 and cand["id"] in pay_excess_cand_ids:
                return True
            return False

        pay_adj: dict[str, list[str]] = {}
        for doc in pass1_pay_docs:
            sig = settlement_signature(doc["settlements"])
            ref_kind, ref_num = doc["explicit_refs"][0]
            if ref_kind in ("FY", None) and ref_num not in self.imported_expense_nums and (
                f"FY:{ref_num}" in self.existing_by_source or f"BE:{ref_num}" in self.existing_by_source
            ):
                raise ValueError(
                    f"付款单 {doc['num']} 明确引用了库中已存在的费用单 {ref_num}，但本次费用单.xlsx 缺少该单据，拒绝导入以防镜像重复记账"
                )
            if ref_kind in ("PO", None) and ref_num not in self.imported_po_nums and ref_num in self.db_po_cash_nums:
                raise ValueError(
                    f"付款单 {doc['num']} 明确引用了库中已存在现结的进货单 {ref_num}，但本次进货单.xlsx 缺少该单据，拒绝导入以防镜像重复记账"
                )
            if ref_kind == "PO":
                cands = self.purchase_cash_docs_by_num.get(ref_num, [])
            elif ref_kind == "FY":
                cands = self.expense_cash_docs_by_num.get(ref_num, [])
            elif ref_kind is None:
                cands = [*self.expense_cash_docs_by_num.get(ref_num, []), *self.purchase_cash_docs_by_num.get(ref_num, [])]
            else:
                cands = []
            eligible = [
                cand["id"]
                for cand in cands
                if (
                    _pay_dept_matches(doc, cand)
                    and cand["bdate"] == doc["bdate"]
                    and cand["party_kind"] == doc["party"][0]
                    and cand["party_id"] == doc["party"][1]
                    and cand["sig"] == sig
                    and _pay_can_dedup_cand(doc, cand, is_pass1=True)
                )
            ]
            if eligible:
                pay_adj[doc["num"]] = eligible
        for doc in pass2_pay_docs:
            sig = settlement_signature(doc["settlements"])
            sig_key = (doc["bdate"], doc["party"][0], doc["party"][1], sig)
            eligible = []
            for cand in (*self.expense_cash_docs_by_sig.get(sig_key, []), *self.purchase_cash_docs_by_sig.get(sig_key, [])):
                if cand["created_ts"] is None or doc["created_ts"] < cand["created_ts"] - MIRROR_TS_BACKWARD_TOL_US:
                    continue
                if doc["fk_note"] != cand["note"]:
                    continue
                if not _pay_dept_matches(doc, cand):
                    continue
                if not _pay_can_dedup_cand(doc, cand, is_pass1=False):
                    continue
                eligible.append(cand)
            if eligible:
                eligible.sort(key=lambda c: (abs(doc["created_ts"] - c["created_ts"]), c["created_ts"], c["id"]))
                pay_adj[doc["num"]] = [c["id"] for c in eligible]
        deduped_nums: set[str] = set(
            match_max_bipartite([d["num"] for d in (*pass1_pay_docs, *pass2_pay_docs)], pay_adj).keys()
        )
        pay_cap_items, pay_cap_remaining = _collect_pay_cap_items(deduped_nums)
        infeasible_pay = find_infeasible_cap_item(pay_cap_items, pay_cap_remaining)
        if infeasible_pay is not None:
            doc, ref_num, dir_amt, need_amt, matched_cands, avail = infeasible_pay
            c0 = matched_cands[0]
            raise ValueError(
                f"付款单 {doc['num']} (冲抵 {need_amt}, 方向 {dir_amt}) 明确引用了当日同往来方已存在现结 ({c0['cash_total']}) 的源单 {ref_num} (总额 {c0['doc_total']})，累计付款超出源单剩余可付额度 ({avail})，疑似源单现结页残缺或镜像冲突，拒绝入账以防重复付款"
            )

        for doc in parsed_docs:
            num, src_key, head, bdate, party, settlements, disc_raw = (
                doc["num"], doc["src_key"], doc["head"], doc["bdate"], doc["party"], doc["settlements"], doc["disc_raw"]
            )
            if num in deduped_nums:
                self.delete_stale_if_unmodified(src_key, "deleted_stale_mirror_payment", fail_if_active_manual_edit=True)
                self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)
                self.stats["skipped_mirror_ordinary_payment"] += 1
                continue
            if not settlements:
                if self.upsert_document(
                    source_number=src_key,
                    doc_kind="PARTY_ADJUST",
                    business_date=bdate,
                    total_amount=abs(disc_raw),
                    party=party,
                    adjust_direction="PAYABLE_DOWN" if disc_raw > 0 else "PAYABLE_UP",
                    note=clean_str(pick(head, "备注", "摘要")) or "付款折让",
                    creator=clean_str(pick(head, "制单人")) or None,
                ):
                    self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)
                continue
            total = sum((s[1] for s in settlements), Decimal("0.00"))
            if total == 0:
                if self._try_import_net_zero_transfer(
                    src_key=src_key,
                    doc_label=f"付款单 {num}",
                    bdate=bdate,
                    settlements=settlements,
                    discount_amount=disc_raw,
                    is_receipt=False,
                    note=clean_str(pick(head, "备注", "摘要")) or None,
                    creator=clean_str(pick(head, "制单人")) or None,
                ):
                    self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)
                continue
            if abs(total) >= OUTLIER_ABS_THRESHOLD and not self.include_outlier:
                if self.delete_stale_if_unmodified(src_key, "deleted_stale_outlier"):
                    self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)
                self.warnings.append(f"Skipped outlier payment {num} amount={total} (pass --include-outlier to force)")
                self.stats["skipped_outlier_payment"] += 1
                continue
            fk_note_val = clean_str(pick(head, "备注", "摘要")) or None
            fk_creator = clean_str(pick(head, "制单人")) or None
            # Positive payments with non-negative discount store discount natively on PAYMENT;
            # negative discounts or red-ink payments with non-zero discount preserve exact balance via paired PARTY_ADJUST (src_key:DISC) ONLY when primary wrote.
            if total > 0 and disc_raw >= 0:
                did_write = self.upsert_document(
                    source_number=src_key,
                    doc_kind="PAYMENT",
                    business_date=bdate,
                    total_amount=total,
                    discount_amount=disc_raw,
                    party=party,
                    note=fk_note_val,
                    creator=fk_creator,
                    settlements=settlements,
                )
                if did_write:
                    self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)
            else:
                did_write = self.upsert_document(
                    source_number=src_key,
                    doc_kind="PAYMENT",
                    business_date=bdate,
                    total_amount=total,
                    discount_amount=Decimal("0.00"),
                    party=party,
                    note=fk_note_val,
                    creator=fk_creator,
                    settlements=settlements,
                )
                if did_write:
                    if disc_raw != 0:
                        disc_wrote = self.upsert_document(
                            source_number=f"{src_key}:DISC",
                            doc_kind="PARTY_ADJUST",
                            business_date=bdate,
                            total_amount=abs(disc_raw),
                            party=party,
                            adjust_direction="PAYABLE_DOWN" if disc_raw > 0 else "PAYABLE_UP",
                            note=f"{fk_note_val or f'付款单 {num}'}（折让调整）",
                            creator=fk_creator,
                        )
                        if not disc_wrote:
                            raise ValueError(
                                f"付款单 {num} 配套折让单 {src_key}:DISC 已被人工修改，继续重导将导致主单与折让脱节，请先人工核查后再重导"
                            )
                    else:
                        self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)

    def import_receipts(self) -> None:
        fpath = find_file(self.data_dir, "收款单.xlsx")
        if not fpath:
            return
        writeoffs_by_num = read_writeoff_sheet(fpath)
        rcpt_rows = read_sheet_rows(fpath, required_col_groups=(("单据编号",), ("收款金额", "实收金额", "金额")))
        assert_has_any_column(rcpt_rows, ("收款金额", "实收金额", "金额"), fpath.name)
        grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for rec in rcpt_rows:
            num = clean_str(pick(rec, "单据编号"))
            if not num:
                row_amt = to_dec(pick(rec, "收款金额", "实收金额", "金额"))
                row_disc = to_dec(pick(rec, "折让", "折让金额", "抹零金额"))
                if row_amt != 0 or row_disc != 0:
                    raise ValueError(f"收款单.xlsx 存在缺少单据编号的非零行 (金额={row_amt}, 折让={row_disc})")
                continue
            grouped[num].append(rec)

        parsed_docs: list[dict[str, Any]] = []
        for num, rows in grouped.items():
            src_key = f"SK:{num}"
            head = rows[0]
            btype = clean_str(pick(head, "业务类型"))
            bdate = parse_date(pick(head, "单据日期"))
            raw_party_code = pick(head, "结算客户编码", "客户编码", "往来单位编码")
            raw_party_name = pick(head, "结算客户", "客户", "往来单位")
            party = self.resolve_party(raw_party_code, raw_party_name, prefer="CUSTOMER")
            self.assert_consistent_group_header(
                doc_label=f"收款单 {num}",
                rows=rows,
                head_date=bdate,
                head_party=party,
                party_code_cols=("结算客户编码", "客户编码", "往来单位编码"),
                party_name_cols=("结算客户", "客户", "往来单位"),
                prefer="CUSTOMER",
            )
            settlements: list[tuple[str, Decimal]] = []
            for r in rows:
                amt = to_dec(pick(r, "收款金额", "实收金额", "金额"))
                if amt == 0:
                    continue
                raw_acc = pick(r, "账号名称", "账号", "结算账户", "收款账户")
                acc_id = self.resolve_account(raw_acc)
                if not acc_id:
                    raise ValueError(f"收款单 {num} 存在无法识别的资金账户: {raw_acc!r} (金额={amt})")
                settlements.append((acc_id, amt))
            disc_raw = to_dec(pick(head, "折让", "折让金额", "抹零金额"))
            if not settlements:
                if disc_raw == 0:
                    if self.delete_stale_if_unmodified(src_key, "deleted_zero_source"):
                        self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)
                    self.stats["skipped_zero"] += 1
                    continue
                if not bdate:
                    raise ValueError(f"收款单 {num} 存在纯折让 ({disc_raw}) 但缺少有效单据日期")
                if not party:
                    raise ValueError(f"收款单 {num} 存在纯折让 ({disc_raw}) 但往来单位无法识别: code={raw_party_code!r}, name={raw_party_name!r}")
            else:
                if not bdate:
                    raise ValueError(f"收款单 {num} 存在非零收款但缺少有效单据日期")
                if not party:
                    raise ValueError(f"收款单 {num} 存在非零收款但往来单位无法识别: code={raw_party_code!r}, name={raw_party_name!r}")
            sk_note = clean_str(pick(head, "备注", "摘要"))
            dept_raw = clean_str(pick(head, "部门", "业务部门", "营业厅"))
            has_dept_col = any(k in head for k in ("部门", "业务部门", "营业厅"))
            scope_kind, sk_hall_id = self.resolve_scope(dept_raw) if dept_raw else (None, None)
            if scope_kind != "HALL":
                sk_hall_id = None
            raw_sk_refs: list[tuple[str | None, str]] = list(writeoffs_by_num.get(num, []))
            for ref_col, ref_kind in (("销货单号", "SA"), ("来源单号", None), ("关联单号", None), ("核销单号", None)):
                rv = clean_str(head.get(ref_col))
                if rv:
                    raw_sk_refs.append((ref_kind, rv))
            explicit_refs = merge_typed_refs(raw_sk_refs)
            sk_btype_code = clean_str(pick(head, "业务类型编码"))
            sk_created_ts = parse_excel_ts(pick(head, "创建时间"))
            parsed_docs.append({
                "num": num,
                "src_key": src_key,
                "head": head,
                "btype": btype,
                "btype_code": sk_btype_code,
                "bdate": bdate,
                "party": party,
                "settlements": settlements,
                "disc_raw": disc_raw,
                "sk_note": sk_note,
                "has_dept_col": has_dept_col,
                "sk_hall_id": sk_hall_id,
                "explicit_refs": explicit_refs,
                "created_ts": sk_created_ts,
            })

        # Unified deterministic maximum-cardinality bipartite matching (explicit refs prioritized first, augmenting paths allowed across passes).
        pass1_rcpt_docs = sorted(
            [
                doc for doc in parsed_docs
                if doc["btype"] == "普通收款"
                and doc["party"][0] == "CUSTOMER"
                and doc["disc_raw"] == 0
                and len(doc["explicit_refs"]) == 1
                and doc["explicit_refs"][0][0] in (None, "SA")
            ],
            key=lambda d: (0 if d["explicit_refs"][0][0] is not None else 1, d["num"]),
        )
        pass2_rcpt_docs = sorted(
            [
                doc for doc in parsed_docs
                if not doc["explicit_refs"]
                and doc["btype"] == "普通收款"
                and doc["btype_code"] == "33"
                and doc["created_ts"] is not None
                and doc["party"][0] == "CUSTOMER"
                and doc["disc_raw"] == 0
            ],
            key=lambda d: (d["created_ts"], d["num"]),
        )
        def _collect_rcpt_cap_items(
            excluded_nums: set[str],
        ) -> tuple[list[tuple[dict[str, Any], str, Decimal, Decimal, list[dict[str, Any]]]], dict[str, Decimal]]:
            cap_rem: dict[str, Decimal] = {}
            cap_items: list[tuple[dict[str, Any], str, Decimal, Decimal, list[dict[str, Any]]]] = []
            for doc in parsed_docs:
                if (
                    doc["num"] in excluded_nums
                    or doc["btype"] != "普通收款"
                    or doc["party"][0] != "CUSTOMER"
                    or not doc["explicit_refs"]
                    or any(rk not in (None, "SA") for rk, _ in doc["explicit_refs"])
                ):
                    continue
                sk_cash = sum((s[1] for s in doc["settlements"]), Decimal("0.00"))
                disc_raw = doc["disc_raw"]
                if doc["settlements"]:
                    if sk_cash == 0:
                        continue
                    dir_amt = sk_cash
                    eff = sk_cash + disc_raw
                    need_amt = max(abs(sk_cash), abs(eff)) if ((sk_cash > 0 and eff > 0) or (sk_cash < 0 and eff < 0)) else abs(sk_cash)
                else:
                    if disc_raw == 0:
                        continue
                    dir_amt = disc_raw
                    need_amt = abs(disc_raw)
                matched_by_id: dict[str, dict[str, Any]] = {}
                all_refs_bounded = True
                for _ref_kind, ref_num in doc["explicit_refs"]:
                    ref_matched = [
                        cand for cand in self.sales_docs_by_number.get(ref_num, [])
                        if not (doc["sk_hall_id"] is not None and cand["hall_id"] != doc["sk_hall_id"])
                        and not (doc["sk_hall_id"] is None and cand["hall_id"] is not None and doc["has_dept_col"])
                        and cand["business_date"] == doc["bdate"]
                        and cand["customer_id"] == doc["party"][1]
                        and _cand_matches_dir(cand, dir_amt)
                    ]
                    if not ref_matched or any(c.get("doc_total") is None for c in ref_matched):
                        all_refs_bounded = False
                        break
                    for cand in ref_matched:
                        matched_by_id[cand["id"]] = cand
                if not all_refs_bounded or not matched_by_id:
                    continue
                matched_cands = list(matched_by_id.values())
                for cand in matched_cands:
                    cid = cand["id"]
                    if cid not in cap_rem:
                        cap_rem[cid] = _cand_remaining_cap(cand)
                ref_label = ",".join(rn for _, rn in doc["explicit_refs"])
                cap_items.append((doc, ref_label, dir_amt, need_amt, matched_cands))
            return cap_items, cap_rem

        rcpt_pre_items, rcpt_pre_remaining = _collect_rcpt_cap_items(set())
        rcpt_excess_cand_ids = analyze_cap_flow(rcpt_pre_items, rcpt_pre_remaining)[1]

        def _rcpt_can_dedup_cand(doc: dict[str, Any], cand: dict[str, Any], *, is_pass1: bool) -> bool:
            if doc["created_ts"] is not None and cand["created_ts"] is not None and doc["created_ts"] < cand["created_ts"] - MIRROR_TS_BACKWARD_TOL_US:
                return False
            sk_cash = sum((s[1] for s in doc["settlements"]), Decimal("0.00"))
            c_tot = cand.get("doc_total")
            c_cash = cand.get("cash_total", Decimal("0.00"))
            if is_pass1 and (c_tot is None or abs(c_cash) + abs(sk_cash) > abs(c_tot)):
                return True
            if doc["sk_note"] != cand["note"]:
                return False
            if doc["btype_code"] and doc["btype_code"] != "33":
                return False
            if (
                cand["created_ts"] is not None
                and doc["created_ts"] is not None
                and -MIRROR_TS_BACKWARD_TOL_US <= (doc["created_ts"] - cand["created_ts"]) <= MIRROR_TS_WINDOW_US
            ):
                return True
            if is_pass1 and cand["id"] in rcpt_excess_cand_ids:
                return True
            return False

        rcpt_adj: dict[str, list[str]] = {}
        for doc in pass1_rcpt_docs:
            _ref_kind, ref_num = doc["explicit_refs"][0]
            sig = settlement_signature(doc["settlements"])
            eligible = [
                cand["id"]
                for cand in sorted(
                    self.sales_docs_by_number.get(ref_num, []),
                    key=lambda c: (c["created_ts"] if c["created_ts"] is not None else float("inf"), c["id"]),
                )
                if (
                    not (doc["sk_hall_id"] is not None and cand["hall_id"] != doc["sk_hall_id"])
                    and not (doc["sk_hall_id"] is None and cand["hall_id"] is not None and doc["has_dept_col"])
                    and cand["business_date"] == doc["bdate"]
                    and cand["customer_id"] == doc["party"][1]
                    and cand["sig"] == sig
                    and _rcpt_can_dedup_cand(doc, cand, is_pass1=True)
                )
            ]
            if eligible:
                rcpt_adj[doc["num"]] = eligible
        for doc in pass2_rcpt_docs:
            sig = settlement_signature(doc["settlements"])
            eligible = []
            for cand in self.sales_docs_by_sig.get((doc["bdate"], doc["party"][1], sig), []):
                if cand["created_ts"] is None or doc["created_ts"] < cand["created_ts"] - MIRROR_TS_BACKWARD_TOL_US:
                    continue
                if doc["sk_hall_id"] is not None and cand["hall_id"] != doc["sk_hall_id"]:
                    continue
                if doc["sk_hall_id"] is None and cand["hall_id"] is not None and doc["has_dept_col"]:
                    continue
                if doc["sk_note"] != cand["note"]:
                    continue
                if not _rcpt_can_dedup_cand(doc, cand, is_pass1=False):
                    continue
                eligible.append(cand)
            if eligible:
                eligible.sort(key=lambda c: (abs(doc["created_ts"] - c["created_ts"]), c["created_ts"], c["id"]))
                rcpt_adj[doc["num"]] = [c["id"] for c in eligible]
        deduped_nums: set[str] = set(
            match_max_bipartite([d["num"] for d in (*pass1_rcpt_docs, *pass2_rcpt_docs)], rcpt_adj).keys()
        )
        rcpt_cap_items, rcpt_cap_remaining = _collect_rcpt_cap_items(deduped_nums)
        infeasible_rcpt = find_infeasible_cap_item(rcpt_cap_items, rcpt_cap_remaining)
        if infeasible_rcpt is not None:
            doc, ref_num, dir_amt, need_amt, matched_cands, avail = infeasible_rcpt
            c0 = matched_cands[0]
            raise ValueError(
                f"收款单 {doc['num']} (冲抵 {need_amt}, 方向 {dir_amt}) 明确引用了当日同客户已存在现结 ({c0['cash_total']}) 的销货单 {ref_num} (应结 {c0['doc_total']})，累计收款超出销货剩余可收额度 ({avail})，疑似现结数据残缺或镜像冲突，拒绝入账以防重复收款"
            )

        for doc in parsed_docs:
            num, src_key, head, bdate, party, settlements, disc_raw, sk_note = (
                doc["num"], doc["src_key"], doc["head"], doc["bdate"], doc["party"], doc["settlements"], doc["disc_raw"], doc["sk_note"]
            )
            if num in deduped_nums:
                self.delete_stale_if_unmodified(src_key, "removed_stale_dedup_sales_receipt", fail_if_active_manual_edit=True)
                self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)
                self.stats["skipped_dedup_sales_receipt"] += 1
                continue
            if not settlements:
                if self.upsert_document(
                    source_number=src_key,
                    doc_kind="PARTY_ADJUST",
                    business_date=bdate,
                    total_amount=abs(disc_raw),
                    party=party,
                    adjust_direction="RECEIVABLE_DOWN" if disc_raw > 0 else "RECEIVABLE_UP",
                    note=sk_note or "收款折让",
                    creator=clean_str(pick(head, "制单人")) or None,
                ):
                    self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)
                continue
            total = sum((s[1] for s in settlements), Decimal("0.00"))
            if total == 0:
                if self._try_import_net_zero_transfer(
                    src_key=src_key,
                    doc_label=f"收款单 {num}",
                    bdate=bdate,
                    settlements=settlements,
                    discount_amount=disc_raw,
                    is_receipt=True,
                    note=sk_note or None,
                    creator=clean_str(pick(head, "制单人")) or None,
                ):
                    self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)
                continue

            sk_creator = clean_str(pick(head, "制单人")) or None
            if total > 0 and disc_raw >= 0:
                did_write = self.upsert_document(
                    source_number=src_key,
                    doc_kind="RECEIPT",
                    business_date=bdate,
                    total_amount=total,
                    discount_amount=disc_raw,
                    party=party,
                    note=sk_note or None,
                    creator=sk_creator,
                    settlements=settlements,
                )
                if did_write:
                    self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)
            else:
                did_write = self.upsert_document(
                    source_number=src_key,
                    doc_kind="RECEIPT",
                    business_date=bdate,
                    total_amount=total,
                    discount_amount=Decimal("0.00"),
                    party=party,
                    note=sk_note or None,
                    creator=sk_creator,
                    settlements=settlements,
                )
                if did_write:
                    if disc_raw != 0:
                        disc_wrote = self.upsert_document(
                            source_number=f"{src_key}:DISC",
                            doc_kind="PARTY_ADJUST",
                            business_date=bdate,
                            total_amount=abs(disc_raw),
                            party=party,
                            adjust_direction="RECEIVABLE_DOWN" if disc_raw > 0 else "RECEIVABLE_UP",
                            note=f"{sk_note or f'收款单 {num}'}（折让调整）",
                            creator=sk_creator,
                        )
                        if not disc_wrote:
                            raise ValueError(
                                f"收款单 {num} 配套折让单 {src_key}:DISC 已被人工修改，继续重导将导致主单与折让脱节，请先人工核查后再重导"
                            )
                    else:
                        self.delete_stale_if_unmodified(f"{src_key}:DISC", "deleted_stale_disc_adjust", fail_if_active_manual_edit=True)

    def import_other_incomes(self) -> None:
        fpath = find_file(self.data_dir, "收入单.xlsx")
        if not fpath:
            return
        has_cash_sheet, cash_by_num = read_cash_settlement_sheet(fpath, ("收款金额", "现结金额", "实收金额", "金额"))
        inc_rows = read_sheet_rows(fpath, required_col_groups=(("单据编号",), ("含税金额", "金额", "收入金额")))
        assert_has_any_column(inc_rows, ("含税金额", "金额", "收入金额"), fpath.name)
        grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for rec in inc_rows:
            num = clean_str(pick(rec, "单据编号"))
            if not num:
                row_amt = to_dec(pick(rec, "含税金额", "金额", "收入金额", "现结金额", "实收金额", "收款金额"))
                if row_amt != 0:
                    raise ValueError(f"收入单.xlsx 存在缺少单据编号的非零行 (金额={row_amt})")
                continue
            grouped[num].append(rec)
        for num, rows in grouped.items():
            src_key = f"SR:{num}"
            head = rows[0]
            bdate = parse_date(pick(head, "单据日期"))
            self.assert_consistent_group_header(doc_label=f"收入单 {num}", rows=rows, head_date=bdate)
            note = clean_str(pick(head, "备注", "表头备注")) or None
            lines: list[tuple[str, Decimal, str | None]] = []
            text_blob = note or ""
            for r in rows:
                amt = to_dec(pick(r, "含税金额", "金额", "收入金额"))
                if amt == 0:
                    continue
                cat_code = clean_str(pick(r, "收入编码", "收入项目编码"))
                cat_name = clean_str(pick(r, "收入名称", "收入项目"))
                cat_id = self.resolve_category("INCOME", cat_code, cat_name)
                is_loan_cat = cat_code == "004" or "贷款" in cat_name
                if not cat_id:
                    cat_id = self.ensure_category(
                        "INCOME",
                        cat_code or cat_name,
                        cat_name or cat_code,
                        "INCOME_OTHER",
                        not is_loan_cat,
                        None if not is_loan_cat else "银行贷款借还（自动排除出经营利润表）",
                        True,
                    )
                elif is_loan_cat:
                    with self.conn.cursor() as cur:
                        cur.execute(
                            "UPDATE naijue_erp.finance_category SET include_in_profit = false, description = COALESCE(description, '银行贷款借还（自动排除出经营利润表）'), version = version + 1 WHERE id = %s::uuid AND include_in_profit = true",
                            (cat_id,),
                        )
                purpose = clean_str(pick(r, "用途", "明细备注", "摘要")) or None
                text_blob += " " + (purpose or "")
                lines.append((cat_id, amt, purpose))
            total = sum((l[1] for l in lines), Decimal("0.00"))
            settlements: list[tuple[str, Decimal]] = []
            if has_cash_sheet and cash_by_num.get(num):
                for xj in cash_by_num.get(num, []):
                    cash_amt = to_dec(pick(xj, "收款金额", "现结金额", "实收金额", "金额"))
                    if cash_amt == 0:
                        continue
                    raw_acc = pick(xj, "账号名称", "账号", "结算账户", "收款账户")
                    acc_id = self.resolve_account(raw_acc)
                    if not acc_id:
                        raise ValueError(f"收入单 {num} 现结页存在无法识别的资金账户: {raw_acc!r} (收款金额={cash_amt})")
                    settlements.append((acc_id, cash_amt))
                header_cash_raw = pick(head, "现结金额", "实收金额", "收款金额")
                if header_cash_raw is not None:
                    xj_cash_sum = sum((s[1] for s in settlements), Decimal("0.00"))
                    if xj_cash_sum != to_dec(header_cash_raw):
                        raise ValueError(
                            f"收入单 {num} 主表现结金额 ({to_dec(header_cash_raw)}) 与现结页合计 ({xj_cash_sum}) 不一致，疑似现结页残缺，拒绝入账"
                        )
            else:
                raw_acc = pick(head, "账号名称", "账号", "结算账户", "收款账户")
                acc_id = self.resolve_account(raw_acc)
                paid_raw = pick(head, "现结金额", "实收金额", "收款金额")
                has_paid_col = any(k in head for k in ("现结金额", "实收金额", "收款金额"))
                cash_amt = to_dec(paid_raw) if (has_paid_col or has_cash_sheet) else total
                if cash_amt != 0:
                    if not acc_id:
                        raise ValueError(f"收入单 {num} 存在无法识别的资金账户: {raw_acc!r} (现结金额={cash_amt})")
                    settlements.append((acc_id, cash_amt))

            cash_sum = sum((s[1] for s in settlements), Decimal("0.00"))
            if total == 0:
                distinct_cats = {l[0] for l in lines if l[1] != 0}
                if len(distinct_cats) > 1:
                    raise ValueError(f"收入单 {num} 收入净额为零但跨 {len(distinct_cats)} 个不同收入项目，无法无损入账，请人工拆分")
                if not settlements:
                    self.delete_stale_if_unmodified(src_key, "deleted_zero_source")
                    self.stats["skipped_zero"] += 1
                    continue
                if not bdate:
                    raise ValueError(f"收入单 {num} 存在非零现结流水但缺少有效单据日期")
                if cash_sum != 0:
                    raise ValueError(f"收入单 {num} 收入净额为零但现结净额非零 ({cash_sum})，无法无损入账，请人工核查")
                self._try_import_net_zero_transfer(
                    src_key=src_key,
                    doc_label=f"收入单 {num}",
                    bdate=bdate,
                    settlements=settlements,
                    is_receipt=True,
                    note=note,
                    creator=clean_str(pick(head, "制单人")) or None,
                )
                continue

            if not bdate:
                raise ValueError(f"收入单 {num} 存在非零收入 ({total}) 但缺少有效单据日期")

            if cash_sum != total:
                raise ValueError(f"收入单 {num} 存在部分现结或未现结 (总额={total}, 现结={cash_sum})，无法无损入账，请核查原单")
            exclude_profit = any(k in text_blob for k in ("大额存单", "存单", "定期存款", "理财本金"))
            self.upsert_document(
                source_number=src_key,
                doc_kind="OTHER_INCOME",
                business_date=bdate,
                total_amount=total,
                exclude_from_profit=exclude_profit,
                note=note,
                creator=clean_str(pick(head, "制单人")) or None,
                lines=lines,
                settlements=settlements,
            )
        if has_cash_sheet:
            orphans = [
                n for n, xj_rows in cash_by_num.items()
                if n not in grouped and any(to_dec(pick(r, "收款金额", "现结金额", "实收金额", "金额")) != 0 for r in xj_rows)
            ]
            if orphans:
                raise ValueError(f"收入单.xlsx 现结页存在无法匹配主表单据编号的非零收款行: {orphans[:5]}")

    def import_supplementary_docs(self) -> None:
        # 1) 银行存取款单 -> ACCOUNT_TRANSFER (ZZ-)
        tr_file = find_file(self.data_dir, "*银行存取款*.xlsx")
        if tr_file:
            tr_rows = read_sheet_rows(tr_file, required_col_groups=(("单据编号",), ("金额", "转账金额")))
            assert_has_any_column(tr_rows, ("金额", "转账金额"), tr_file.name)
            seen_tr_nums: set[str] = set()
            for rec in tr_rows:
                num = clean_str(pick(rec, "单据编号"))
                if not num:
                    row_amt = to_dec(pick(rec, "金额", "转账金额"))
                    if row_amt != 0:
                        raise ValueError(f"银行存取款单存在缺少单据编号的非零行 (金额={row_amt})")
                    continue
                if num in seen_tr_nums:
                    raise ValueError(f"银行存取款单存在重复单据编号 {num}，拒绝覆盖或删单，请核查源文件")
                seen_tr_nums.add(num)
                src_key = f"YH:{num}"
                bdate = parse_date(pick(rec, "单据日期"))
                raw_from = pick(rec, "转出账号", "转出账户", "源账号")
                raw_to = pick(rec, "转入账号", "转入账户", "目标账号")
                from_acc = self.resolve_account(raw_from)
                to_acc = self.resolve_account(raw_to)
                amt = to_dec(pick(rec, "金额", "转账金额"))
                if amt == 0:
                    self.delete_stale_if_unmodified(src_key, "deleted_zero_source", legacy_aliases=(f"BT:{num}",))
                    self.stats["skipped_zero"] += 1
                    continue
                if not bdate:
                    raise ValueError(f"银行存取款单 {num} 存在非零金额 ({amt}) 但缺少有效单据日期")
                if amt < 0:
                    raise ValueError(f"银行存取款单 {num} 金额不能为负数 ({amt})")
                if not from_acc or not to_acc or from_acc == to_acc:
                    raise ValueError(f"银行存取款单 {num} 转出/转入账户无法识别或相同: {raw_from!r} -> {raw_to!r}")
                self.upsert_document(
                    source_number=src_key,
                    legacy_aliases=(f"BT:{num}",),
                    doc_kind="ACCOUNT_TRANSFER",
                    business_date=bdate,
                    total_amount=amt,
                    from_account_id=from_acc,
                    to_account_id=to_acc,
                    note=clean_str(pick(rec, "备注", "摘要")) or None,
                    creator=clean_str(pick(rec, "制单人")) or None,
                )

        # 2) 其他应收单 -> PARTY_ADJUST (QZ-)
        ar_file = find_file(self.data_dir, "*其他应收*.xlsx")
        if ar_file:
            ar_rows = read_sheet_rows(ar_file, required_col_groups=(("单据编号",), ("金额", "应收金额", "总金额")))
            assert_has_any_column(ar_rows, ("金额", "应收金额", "总金额"), ar_file.name)
            seen_ar_nums: set[str] = set()
            for rec in ar_rows:
                num = clean_str(pick(rec, "单据编号"))
                if not num:
                    row_amt = to_dec(pick(rec, "金额", "应收金额", "总金额"))
                    if row_amt != 0:
                        raise ValueError(f"其他应收单存在缺少单据编号的非零行 (金额={row_amt})")
                    continue
                if num in seen_ar_nums:
                    raise ValueError(f"其他应收单存在重复单据编号 {num}，拒绝覆盖或删单，请核查源文件")
                seen_ar_nums.add(num)
                src_key = f"QTYS:{num}"
                bdate = parse_date(pick(rec, "单据日期"))
                raw_code = pick(rec, "结算客户编码", "客户编码", "往来单位编码", "编码")
                raw_name = pick(rec, "结算客户", "客户", "往来单位", "名称")
                party = self.resolve_party(raw_code, raw_name, prefer="CUSTOMER")
                amt = to_dec(pick(rec, "金额", "应收金额", "总金额"))
                if amt == 0:
                    self.delete_stale_if_unmodified(src_key, "deleted_zero_source", legacy_aliases=(f"OR:{num}",))
                    self.stats["skipped_zero"] += 1
                    continue
                if not bdate:
                    raise ValueError(f"其他应收单 {num} 存在非零金额 ({amt}) 但缺少有效单据日期")
                if not party:
                    raise ValueError(f"其他应收单 {num} 存在非零金额 ({amt}) 但往来单位无法识别: code={raw_code!r}, name={raw_name!r}")
                self.upsert_document(
                    source_number=src_key,
                    legacy_aliases=(f"OR:{num}",),
                    doc_kind="PARTY_ADJUST",
                    business_date=bdate,
                    total_amount=abs(amt),
                    party=party,
                    adjust_direction="RECEIVABLE_UP" if amt > 0 else "RECEIVABLE_DOWN",
                    note=clean_str(pick(rec, "备注", "摘要")) or None,
                    creator=clean_str(pick(rec, "制单人")) or None,
                )

        # 3) 其他应付单 -> RECEIPT (SK-) if bank account present (e.g. 305程杨借入), else PARTY_ADJUST (QZ-)
        ap_file = find_file(self.data_dir, "*其他应付*.xlsx")
        if ap_file:
            ap_rows = read_sheet_rows(ap_file, required_col_groups=(("单据编号",), ("金额", "应付金额", "总金额")))
            assert_has_any_column(ap_rows, ("金额", "应付金额", "总金额"), ap_file.name)
            seen_ap_nums: set[str] = set()
            for rec in ap_rows:
                num = clean_str(pick(rec, "单据编号"))
                if not num:
                    row_amt = to_dec(pick(rec, "金额", "应付金额", "总金额"))
                    if row_amt != 0:
                        raise ValueError(f"其他应付单存在缺少单据编号的非零行 (金额={row_amt})")
                    continue
                if num in seen_ap_nums:
                    raise ValueError(f"其他应付单存在重复单据编号 {num}，拒绝覆盖或删单，请核查源文件")
                seen_ap_nums.add(num)
                src_key = f"QTYF:{num}"
                bdate = parse_date(pick(rec, "单据日期"))
                raw_code = pick(rec, "供应商编码", "往来单位编码", "编码")
                raw_name = pick(rec, "供应商", "往来单位", "名称")
                party = self.resolve_party(raw_code, raw_name, prefer="SUPPLIER")
                amt = to_dec(pick(rec, "金额", "应付金额", "总金额"))
                raw_acc = pick(rec, "账号名称", "账号", "结算账户", "收款账户")
                acc_id = self.resolve_account(raw_acc)
                ap_aliases: list[str] = [f"OP:{num}"]
                if (
                    not self.legacy_qtyf305_claimed
                    and self.legacy_qtyf305_meta is not None
                    and party is not None
                    and bdate is not None
                    and amt != 0
                ):
                    l_pkind, l_pid, l_tot, l_bdate = self.legacy_qtyf305_meta
                    if party == (l_pkind, l_pid) and abs(amt) == abs(l_tot) and bdate == l_bdate:
                        ap_aliases.append("QTYF-305")
                        self.legacy_qtyf305_claimed = True
                ap_alias_tuple = tuple(ap_aliases)
                if amt == 0:
                    self.delete_stale_if_unmodified(src_key, "deleted_zero_source", legacy_aliases=ap_alias_tuple)
                    self.stats["skipped_zero"] += 1
                    continue
                if not bdate:
                    raise ValueError(f"其他应付单 {num} 存在非零金额 ({amt}) 但缺少有效单据日期")
                if not party:
                    raise ValueError(f"其他应付单 {num} 存在非零金额 ({amt}) 但往来单位无法识别: code={raw_code!r}, name={raw_name!r}")
                if clean_str(raw_acc) and not acc_id:
                    raise ValueError(f"其他应付单 {num} 存在无法识别的资金账户: {raw_acc!r}")
                if acc_id:
                    self.upsert_document(
                        source_number=src_key,
                        legacy_aliases=ap_alias_tuple,
                        doc_kind="RECEIPT",
                        business_date=bdate,
                        total_amount=amt,
                        party=party,
                        note=clean_str(pick(rec, "备注", "摘要")) or "借入款项",
                        creator=clean_str(pick(rec, "制单人")) or None,
                        settlements=[(acc_id, amt)],
                    )
                else:
                    self.upsert_document(
                        source_number=src_key,
                        legacy_aliases=ap_alias_tuple,
                        doc_kind="PARTY_ADJUST",
                        business_date=bdate,
                        total_amount=abs(amt),
                        party=party,
                        adjust_direction="PAYABLE_UP" if amt > 0 else "PAYABLE_DOWN",
                        note=clean_str(pick(rec, "备注", "摘要")) or None,
                        creator=clean_str(pick(rec, "制单人")) or None,
                    )

    def import_purchase_bridge(self) -> None:
        fpath = find_file(self.data_dir, "进货单.xlsx")
        if not fpath:
            return
        has_cash_sheet, cash_by_num = read_cash_settlement_sheet(fpath, ("付款金额", "现结金额", "实付金额", "金额"))
        po_rows = read_sheet_rows(fpath, required_col_groups=(("单据编号",), ("含税金额", "金额", "价税合计", "含税总金额")))
        assert_has_any_column(po_rows, ("含税金额", "金额", "价税合计", "含税总金额"), fpath.name)
        grouped: dict[tuple[str, str | None], list[dict[str, Any]]] = defaultdict(list)
        suppliers_for_num_in_wb: dict[str, set[str]] = defaultdict(set)
        claimed_bridge_keys: dict[tuple[str, str], str] = {}
        last_group_key: tuple[str, str | None] | None = None
        for rec in po_rows:
            num = clean_str(pick(rec, "单据编号"))
            if num:
                raw_sc = pick(rec, "供应商编码", "往来单位编码")
                raw_sn = pick(rec, "供应商", "往来单位")
                row_sup = self.resolve_supplier(raw_sc, raw_sn)
                if row_sup is None and (clean_str(raw_sc) or clean_str(raw_sn)):
                    row_sup_key: str | None = f"UNRESOLVED:{clean_str(raw_sc)}|{clean_str(raw_sn)}"
                elif row_sup is None and last_group_key is not None and last_group_key[0] == num:
                    row_sup_key = last_group_key[1]
                else:
                    row_sup_key = row_sup
                group_key: tuple[str, str | None] = (num, row_sup_key)
                last_group_key = group_key
                grouped[group_key].append(rec)
                if row_sup:
                    suppliers_for_num_in_wb[num].add(row_sup)
                continue
            if last_group_key is not None and (
                clean_str(pick(rec, "存货名称", "存货编码"))
                or pick(rec, "含税金额", "金额", "价税合计") not in (None, "")
            ):
                grouped[last_group_key].append(rec)
                continue
            row_amt = to_dec(pick(rec, "含税金额", "金额", "价税合计", "含税总金额", "现结金额", "付款金额", "实付金额"))
            if row_amt != 0:
                raise ValueError(f"进货单.xlsx 存在缺少单据编号的非零行 (金额={row_amt})")
        for (num, _group_sup_key), rows in grouped.items():
            self.imported_po_nums.add(num)
            head = rows[0]
            bdate = parse_date(pick(head, "单据日期"))
            raw_sup_code = pick(head, "供应商编码", "往来单位编码")
            raw_sup_name = pick(head, "供应商", "往来单位")
            supplier_id = self.resolve_supplier(raw_sup_code, raw_sup_name)
            self.assert_consistent_group_header(
                doc_label=f"进货单 {num}",
                rows=rows,
                head_date=bdate,
                head_party=("SUPPLIER", supplier_id) if supplier_id else None,
                party_code_cols=("供应商编码", "往来单位编码"),
                party_name_cols=("供应商", "往来单位"),
                supplier_only=True,
            )
            btype = "PURCHASE_RETURN" if "退" in clean_str(pick(head, "业务类型")) else "PURCHASE"
            line_sum = sum((to_dec(pick(r, "含税金额", "金额", "价税合计")) for r in rows), Decimal("0.00"))
            header_total = to_dec(pick(head, "含税总金额"))
            payable = line_sum if line_sum != 0 else header_total

            cash_paid = Decimal("0.00")
            acc_id: str | None = None
            po_cash_legs: list[tuple[str, Decimal]] = []
            if has_cash_sheet and cash_by_num.get(num):
                xj_rows = cash_by_num.get(num, [])
                if len(suppliers_for_num_in_wb.get(num, set())) > 1 and any(
                    to_dec(pick(xj, "付款金额", "现结金额", "实付金额", "金额")) != 0 for xj in xj_rows
                ):
                    raise ValueError(f"进货单 {num} 存在多个不同供应商且现结页存在非零现结，无法按单号唯一归属现结账户，请人工拆分")
                distinct_accs: set[str] = set()
                raw_xj_cash_sum = Decimal("0.00")
                for xj in xj_rows:
                    amt = to_dec(pick(xj, "付款金额", "现结金额", "实付金额", "金额"))
                    if amt == 0:
                        continue
                    raw_xj_cash_sum += amt
                    if abs(amt) >= OUTLIER_ABS_THRESHOLD and not self.include_outlier:
                        self.warnings.append(f"Skipped outlier purchase cash {num} amount={amt}")
                        continue
                    raw_acc = pick(xj, "账号名称", "账号", "结算账户", "付款账户")
                    resolved = self.resolve_account(raw_acc)
                    if not resolved:
                        raise ValueError(f"进货单 {num} 现结页存在无法识别的资金账户: {raw_acc!r} (付款金额={amt})")
                    distinct_accs.add(resolved)
                    po_cash_legs.append((resolved, amt))
                    cash_paid += amt
                if len(distinct_accs) > 1:
                    raise ValueError(f"进货单 {num} 现结页存在多个不同资金账户，桥接表无法单账户入账，请核查原单")
                if len({1 if a > 0 else -1 for _, a in po_cash_legs}) > 1:
                    raise ValueError(f"进货单 {num} 现结页同时存在正向付款与反向退款流水，桥接表无法单笔净额无损记录双向流水，请核查拆分")
                header_po_cash = pick(head, "现结金额", "付款金额", "实付金额")
                if header_po_cash is not None and raw_xj_cash_sum != to_dec(header_po_cash):
                    raise ValueError(
                        f"进货单 {num} 主表现结金额 ({to_dec(header_po_cash)}) 与现结页合计 ({raw_xj_cash_sum}) 不一致，疑似现结页残缺，拒绝入账"
                    )
                acc_id = next(iter(distinct_accs), None)
            else:
                cash_paid = to_dec(pick(head, "现结金额", "付款金额", "实付金额"))
                if abs(cash_paid) >= OUTLIER_ABS_THRESHOLD and not self.include_outlier:
                    self.warnings.append(f"Skipped outlier purchase cash {num} amount={cash_paid}")
                    cash_paid = Decimal("0.00")
                raw_acc = pick(head, "账号名称", "账号", "结算账户")
                acc_id = self.resolve_account(raw_acc) if cash_paid != 0 else None
                if cash_paid != 0 and not acc_id:
                    raise ValueError(f"进货单 {num} 现结金额 {cash_paid} 对应的资金账户无法识别: {raw_acc!r}")
                if cash_paid != 0 and acc_id:
                    po_cash_legs.append((acc_id, cash_paid))

            # Serialize with sync_finance_purchase_bridge_supplier trigger on the same PO number
            # so concurrent purchase_header supplier edits cannot race with bridge writes.
            allowed_other_sups = suppliers_for_num_in_wb.get(num, set())
            bridge_supplier_id = supplier_id
            with self.conn.cursor() as cur:
                cur.execute("SELECT pg_advisory_xact_lock(hashtextextended('naijue:finance-po-bridge:' || %s, 0))", (num,))
                cur.execute("SELECT supplier_id::text, status, total_amount FROM naijue_erp.purchase_header WHERE number = %s", (num,))
                live_rows = cur.fetchall()
                for stale_key in [k for k in self.all_po_keys if k[0] == num]:
                    self.all_po_keys.discard(stale_key)
                    self.live_po_totals.pop(stale_key, None)
                for psup, pst, ptot in live_rows:
                    pkey = (num, str(psup))
                    self.all_po_keys.add(pkey)
                    if pst == "APPROVED":
                        self.live_po_totals[pkey] = to_dec(ptot)
                if supplier_id:
                    cur.execute(
                        """
                        SELECT DISTINCT ph.supplier_id::text
                        FROM naijue_erp.purchase_header ph
                        JOIN naijue_erp.audit_change ac
                          ON ac.object_type = 'PURCHASE' AND ac.object_id = ph.id
                        WHERE ph.number = %s
                          AND COALESCE(ac.before_values->>'supplierId', ac.before_values->'header'->>'supplierId') = %s
                          AND ph.supplier_id::text <> %s
                        """,
                        (num, supplier_id, supplier_id),
                    )
                    refreshed_targets = {clean_str(r[0]) for r in cur.fetchall() if clean_str(r[0])}
                    if refreshed_targets:
                        self.reassigned_po_targets[(num, supplier_id)] = refreshed_targets
                    else:
                        self.reassigned_po_targets.pop((num, supplier_id), None)
                    cur.execute(
                        "SELECT supplier_id::text FROM naijue_erp.finance_purchase_ap_bridge WHERE number = %s AND supplier_id <> %s::uuid",
                        (num, supplier_id),
                    )
                    bridge_other_sups = [str(r[0]) for r in cur.fetchall()]
                    other_sups = [
                        s for s in bridge_other_sups
                        if s not in allowed_other_sups and (num, s) not in self.all_po_keys
                    ]
                    if other_sups:
                        raise ValueError(
                            f"进货单 {num} 在采购桥接表中已关联到其他历史供应商 ({other_sups[0]})，与当前供应商 ({supplier_id}) 冲突；请先人工核查并清理旧桥接记录后再重导"
                        )
                    audit_targets = getattr(self, "reassigned_po_targets", {}).get((num, supplier_id), set())
                    if (num, supplier_id) not in self.all_po_keys and audit_targets:
                        if len(audit_targets) == 1:
                            target_sup = next(iter(audit_targets))
                            if target_sup in allowed_other_sups:
                                raise ValueError(
                                    f"进货单 {num} 已由供应商 ({supplier_id}) 改派给 ({target_sup})，但本次工作簿同时包含 ({target_sup}) 的同号独立进货单，无法唯一合并，请人工核查"
                                )
                            bridge_supplier_id = target_sup
                            # Remove any stale bridge left under the former supplier (e.g. edited before trigger install)
                            cur.execute(
                                "DELETE FROM naijue_erp.finance_purchase_ap_bridge WHERE number = %s AND supplier_id = %s::uuid",
                                (num, supplier_id),
                            )
                        else:
                            raise ValueError(
                                f"进货单 {num} 存在多个历史改派目标供应商 ({sorted(audit_targets)})，无法唯一归属采购桥接"
                            )
                    if bridge_supplier_id:
                        bkey = (num, bridge_supplier_id)
                        prev_src_sup = claimed_bridge_keys.get(bkey)
                        if prev_src_sup is not None and prev_src_sup != supplier_id:
                            raise ValueError(
                                f"进货单 {num} 的多个原始供应商 ({prev_src_sup}, {supplier_id}) 均映射到同一目标供应商 ({bridge_supplier_id})，无法唯一合并采购桥接，请人工核查"
                            )
                        claimed_bridge_keys[bkey] = supplier_id
            with self.conn.cursor() as cur:
                if not supplier_id and payable == 0 and cash_paid == 0:
                    cur.execute("SELECT supplier_id::text FROM naijue_erp.finance_purchase_ap_bridge WHERE number = %s", (num,))
                    existing_sups = [str(r[0]) for r in cur.fetchall()]
                    if existing_sups:
                        raise ValueError(
                            f"进货单 {num} 归零重导缺少可识别的供应商，但采购桥接表中已存在历史记录 ({existing_sups[0]})，拒绝静默保留旧欠款/现付"
                        )
                    legacy_ids = [did for did, _lnum, _lmanual in self.legacy_po_cash_by_num.get(num, [])]
                    for bk in (f"PS:{num}", f"PO:{num}", f"PO_CASH:{num}", f"CG:{num}"):
                        for did, _lnum, _lmanual in self.legacy_companions_by_base.get(bk, []):
                            if did not in legacy_ids:
                                legacy_ids.append(did)
                        if bk in self.existing_by_source:
                            edid = self.existing_by_source[bk][0]
                            if edid not in legacy_ids:
                                legacy_ids.append(edid)
                    if legacy_ids:
                        cur.execute(
                            "SELECT number FROM naijue_erp.finance_document WHERE id = ANY(%s::uuid[]) AND status <> 'VOID' FOR UPDATE",
                            (legacy_ids,),
                        )
                        active_legacy = [str(r[0]) for r in cur.fetchall()]
                        if active_legacy:
                            raise ValueError(
                                f"进货单 {num} 归零重导缺少可识别的供应商，但存在未作废的旧版现结/伴生单据 {active_legacy}，拒绝静默保留旧现付"
                            )

            # If already in live purchase_header for the same supplier AND has NO T+ cash settlement, purchase_header covers AP completely;
            # if it HAS T+ cash_paid != 0, keep the bridge row so cash outflow & net AP remain exact!
            po_key = (num, bridge_supplier_id) if bridge_supplier_id else None
            if po_key is not None and po_key in self.all_po_keys and cash_paid == 0:
                self.retire_legacy_po_cash(num, supplier_id, allowed_other_sups)
                with self.conn.cursor() as cur:
                    cur.execute("DELETE FROM naijue_erp.finance_purchase_ap_bridge WHERE number = %s AND supplier_id = %s::uuid", (num, bridge_supplier_id))
                orig_po_tot = payable if payable != 0 else self.live_po_totals.get(po_key, Decimal("0.00"))
                if bdate and supplier_id and orig_po_tot != 0:
                    po_dept = clean_str(pick(head, "部门", "业务部门", "营业厅"))
                    po_has_dept_col = any(k in head for k in ("部门", "业务部门", "营业厅"))
                    self.purchase_cash_docs_by_num[num].append({
                        "id": f"PO:{num}:{supplier_id}", "number": num, "bdate": bdate,
                        "party_kind": "SUPPLIER", "party_id": supplier_id, "sig": (),
                        "dept": po_dept, "has_dept_col": po_has_dept_col, "note": clean_str(pick(head, "备注")) or "",
                        "created_ts": parse_excel_ts(pick(head, "创建时间")),
                        "doc_total": orig_po_tot, "cash_total": Decimal("0.00"),
                    })
                continue
            if po_key is not None and po_key in self.live_po_totals and payable == 0:
                payable = self.live_po_totals[po_key]

            if payable == 0 and cash_paid == 0:
                self.retire_legacy_po_cash(num, supplier_id, allowed_other_sups)
                if bridge_supplier_id:
                    with self.conn.cursor() as cur:
                        cur.execute("DELETE FROM naijue_erp.finance_purchase_ap_bridge WHERE number = %s AND supplier_id = %s::uuid", (num, bridge_supplier_id))
                self.stats["skipped_zero"] += 1
                continue
            if not bdate:
                raise ValueError(f"进货单 {num} 存在非零应付/现结但缺少有效单据日期")
            if not supplier_id:
                raise ValueError(f"进货单 {num} 供应商无法匹配到供应商档案 (code={raw_sup_code!r}, name={raw_sup_name!r}, payable={payable}, cash={cash_paid})")
            if abs(payable) >= OUTLIER_ABS_THRESHOLD and not self.include_outlier:
                self.retire_legacy_po_cash(num, supplier_id, allowed_other_sups)
                with self.conn.cursor() as cur:
                    cur.execute("DELETE FROM naijue_erp.finance_purchase_ap_bridge WHERE number = %s AND supplier_id = %s::uuid", (num, bridge_supplier_id))
                self.warnings.append(f"Skipped outlier purchase {num} payable={payable}")
                continue
            po_note = clean_str(pick(head, "备注")) or None
            self.retire_legacy_po_cash(num, supplier_id, allowed_other_sups)
            with self.conn.cursor() as cur:
                cur.execute(
                    """INSERT INTO naijue_erp.finance_purchase_ap_bridge (
                         id, number, business_date, business_type, supplier_id, payable_amount,
                         cash_paid_amount, payment_account_id, warehouse_name, note, status
                       ) VALUES (%s::uuid,%s,%s::date,%s,%s::uuid,%s::numeric,%s::numeric,%s::uuid,%s,%s,'APPROVED')
                       ON CONFLICT (number, supplier_id) DO UPDATE SET
                         business_date = EXCLUDED.business_date,
                         business_type = EXCLUDED.business_type,
                         payable_amount = EXCLUDED.payable_amount,
                         cash_paid_amount = EXCLUDED.cash_paid_amount,
                         payment_account_id = EXCLUDED.payment_account_id,
                         warehouse_name = EXCLUDED.warehouse_name,
                         note = EXCLUDED.note""",
                    (
                        str(uuid.uuid4()), num, bdate, btype, bridge_supplier_id, payable,
                        cash_paid, acc_id, clean_str(pick(head, "仓库")) or None, po_note,
                    ),
                )
            po_sig = settlement_signature(po_cash_legs) if (cash_paid != 0 and acc_id) else ()
            if po_sig or payable != 0:
                po_dept = clean_str(pick(head, "部门", "业务部门", "营业厅"))
                po_has_dept_col = any(k in head for k in ("部门", "业务部门", "营业厅"))
                entry = {
                    "id": f"PO:{num}:{supplier_id}", "number": num, "bdate": bdate,
                    "party_kind": "SUPPLIER", "party_id": supplier_id, "sig": po_sig,
                    "dept": po_dept, "has_dept_col": po_has_dept_col, "note": po_note or "",
                    "created_ts": parse_excel_ts(pick(head, "创建时间")),
                    "doc_total": payable, "cash_total": cash_paid,
                }
                self.purchase_cash_docs_by_num[num].append(entry)
                if po_sig:
                    self.purchase_cash_docs_by_sig[(bdate, "SUPPLIER", supplier_id, po_sig)].append(entry)
            self.stats["purchase_bridge"] += 1
        if has_cash_sheet:
            orphans = [
                n for n, xj_rows in cash_by_num.items()
                if n not in self.imported_po_nums and any(to_dec(pick(r, "付款金额", "现结金额", "实付金额", "金额")) != 0 for r in xj_rows)
            ]
            if orphans:
                raise ValueError(f"进货单.xlsx 现结页存在无法匹配主表单据编号的非零付款行: {orphans[:5]}")

    def verify_balances(self) -> int:
        mismatches = 0
        fund_bench = find_file(self.data_dir, "*现金银行余额表*.xlsx")
        if not fund_bench:
            print("[ERROR] 缺少资金对账基准文件 (*现金银行余额表*.xlsx)，无法完成余额核对")
            mismatches += 1
        else:
            with self.conn.cursor() as cur:
                cur.execute("""
                    WITH fm AS (
                      SELECT payment_account_id AS aid, amount AS d FROM naijue_erp.finance_opening_fund
                      UNION ALL SELECT ss.payment_account_id, CASE WHEN ss.direction='REFUND' THEN -ss.amount ELSE ss.amount END FROM naijue_erp.sales_settlement ss JOIN naijue_erp.sales_header h ON h.id=ss.sales_id WHERE h.status='APPROVED' AND ss.amount>0
                      UNION ALL SELECT b.payment_account_id, -b.cash_paid_amount FROM naijue_erp.finance_purchase_ap_bridge b WHERE b.status='APPROVED' AND b.payment_account_id IS NOT NULL AND b.cash_paid_amount<>0 AND (NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number=b.number AND ph.supplier_id=b.supplier_id) OR EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number=b.number AND ph.supplier_id=b.supplier_id AND ph.status='APPROVED'))
                      UNION ALL SELECT fs.payment_account_id, CASE WHEN d.doc_kind IN ('RECEIPT','OTHER_INCOME') THEN fs.amount ELSE -fs.amount END FROM naijue_erp.finance_document_settlement fs JOIN naijue_erp.finance_document d ON d.id=fs.document_id WHERE d.status='APPROVED' AND d.doc_kind IN ('PAYMENT','RECEIPT','EXPENSE','OTHER_INCOME')
                      UNION ALL SELECT from_account_id, -total_amount FROM naijue_erp.finance_document WHERE status='APPROVED' AND doc_kind='ACCOUNT_TRANSFER'
                      UNION ALL SELECT to_account_id, total_amount FROM naijue_erp.finance_document WHERE status='APPROVED' AND doc_kind='ACCOUNT_TRANSFER'
                    )
                    SELECT aid::text, COALESCE(SUM(d), 0) FROM fm GROUP BY aid
                """)
                actual = {r[0]: to_dec(r[1]) for r in cur.fetchall()}
            expected_by_acc: dict[str, tuple[str, Decimal]] = {}
            fund_diffs = 0
            for _sheet_name, rows in read_all_sheets(fund_bench):
                for rec in rows:
                    raw_acc = pick(rec, "账号名称", "账号", "账户名称")
                    expected = to_dec(pick(rec, "期末余额", "余额"))
                    if not clean_str(raw_acc) and expected == 0:
                        continue
                    aid = self.resolve_account(raw_acc)
                    if not aid:
                        print(f"[FUND UNMATCHED] {raw_acc!r} expected={expected}")
                        fund_diffs += 1
                        mismatches += 1
                        continue
                    prev_label, prev_exp = expected_by_acc.get(aid, (clean_str(raw_acc), Decimal("0.00")))
                    expected_by_acc[aid] = (prev_label, prev_exp + expected)
            for aid in sorted(set(actual.keys()) | set(expected_by_acc.keys())):
                label, expected = expected_by_acc.get(aid, (aid, Decimal("0.00")))
                got = actual.get(aid, Decimal("0.00"))
                if got != expected:
                    print(f"[FUND DIFF] {label} expected={expected} actual={got} diff={got - expected}")
                    fund_diffs += 1
                    mismatches += 1
            print(f"Fund balance check done: {fund_diffs} mismatches")

        party_bench = find_file(self.data_dir, "*往来余额表*.xlsx")
        if not party_bench:
            print("[ERROR] 缺少往来对账基准文件 (*往来余额表*.xlsx)，无法完成余额核对")
            mismatches += 1
        else:
            party_diffs = 0
            with self.conn.cursor() as cur:
                cur.execute("""
                    WITH pm AS (
                      SELECT party_kind, party_id, net_receivable AS d FROM naijue_erp.finance_opening_party
                      UNION ALL SELECT 'SUPPLIER', b.supplier_id, -(b.payable_amount - b.cash_paid_amount) FROM naijue_erp.finance_purchase_ap_bridge b WHERE b.status='APPROVED' AND NOT EXISTS (SELECT 1 FROM naijue_erp.purchase_header ph WHERE ph.number=b.number AND ph.supplier_id=b.supplier_id)
                      UNION ALL SELECT 'SUPPLIER', ph.supplier_id, -(ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END) FROM (SELECT ph.*, b.cash_paid_amount AS bridge_cash, ROW_NUMBER() OVER (PARTITION BY ph.number, ph.supplier_id ORDER BY ph.created_at ASC NULLS LAST, ph.id ASC) AS rn FROM naijue_erp.purchase_header ph LEFT JOIN naijue_erp.finance_purchase_ap_bridge b ON b.number=ph.number AND b.supplier_id=ph.supplier_id AND b.status='APPROVED' WHERE ph.status='APPROVED') ph WHERE (ph.total_amount - CASE WHEN ph.rn = 1 THEN COALESCE(ph.bridge_cash, 0) ELSE 0 END) <> 0
                      UNION ALL SELECT 'CUSTOMER', h.customer_id, h.net_due - COALESCE((SELECT SUM(CASE WHEN ss.direction='REFUND' THEN -ss.amount ELSE ss.amount END) FROM naijue_erp.sales_settlement ss WHERE ss.sales_id=h.id),0) FROM naijue_erp.sales_header h WHERE h.status='APPROVED'
                      UNION ALL SELECT d.party_kind, d.party_id, CASE d.doc_kind WHEN 'PAYMENT' THEN d.total_amount+d.discount_amount WHEN 'RECEIPT' THEN -(d.total_amount+d.discount_amount) WHEN 'PARTY_ADJUST' THEN CASE WHEN d.adjust_direction IN ('RECEIVABLE_UP','PAYABLE_DOWN') THEN d.total_amount ELSE -d.total_amount END WHEN 'EXPENSE' THEN -(d.total_amount - COALESCE((SELECT SUM(fs.amount) FROM naijue_erp.finance_document_settlement fs WHERE fs.document_id=d.id),0)) ELSE 0 END FROM naijue_erp.finance_document d WHERE d.status='APPROVED' AND d.party_id IS NOT NULL
                    )
                    SELECT party_kind, party_id::text, COALESCE(SUM(d), 0) FROM pm GROUP BY party_kind, party_id
                """)
                actual = {(r[0], r[1]): to_dec(r[2]) for r in cur.fetchall()}
            expected_by_party: dict[tuple[str, str], tuple[str, Decimal]] = {}
            for sheet_name, rows in read_all_sheets(party_bench):
                is_ar_sheet = "应收" in sheet_name and "应付" not in sheet_name
                is_ap_sheet = "应付" in sheet_name and "应收" not in sheet_name
                prefer = "SUPPLIER" if is_ap_sheet else "CUSTOMER"
                for rec in rows:
                    code_raw = pick(rec, "结算客户编码", "客户编码", "供应商编码", "往来单位编码", "编码")
                    name_raw = pick(rec, "结算客户", "客户", "供应商", "往来单位", "名称")
                    if is_ar_sheet:
                        expected = to_dec(pick(rec, "期末余额", "期末应收", "应收余额"))
                    elif is_ap_sheet:
                        expected = -to_dec(pick(rec, "期末余额", "期末应付", "应付余额"))
                    else:
                        ar = to_dec(pick(rec, "期末应收", "应收余额"))
                        ap = to_dec(pick(rec, "期末应付", "应付余额"))
                        expected = ar - ap if (ar != 0 or ap != 0) else to_dec(pick(rec, "期末余额"))
                    if not clean_str(code_raw) and not clean_str(name_raw) and expected == 0:
                        continue
                    party = self.resolve_party(code_raw, name_raw, prefer=prefer)
                    if not party:
                        print(f"[PARTY UNMATCHED] [{sheet_name}] code={code_raw!r} name={name_raw!r} expected={expected}")
                        party_diffs += 1
                        mismatches += 1
                        continue
                    prev_label, prev_exp = expected_by_party.get(party, (clean_str(name_raw) or clean_str(code_raw), Decimal("0.00")))
                    expected_by_party[party] = (prev_label, prev_exp + expected)
            for pkey in sorted(set(actual.keys()) | set(expected_by_party.keys())):
                label, expected = expected_by_party.get(pkey, (f"{pkey[0]}:{pkey[1]}", Decimal("0.00")))
                got = actual.get(pkey, Decimal("0.00"))
                if got != expected:
                    print(f"[PARTY DIFF] {label} expected={expected} actual={got} diff={got - expected}")
                    party_diffs += 1
                    mismatches += 1
            print(f"Party balance check done: {party_diffs} mismatches")
        return mismatches


def main() -> int:
    parser = argparse.ArgumentParser(description="Import T+ finance history 1:1 into Naijue ERP")
    parser.add_argument("--dsn", required=True, help="PostgreSQL connection DSN")
    parser.add_argument("--data-dir", required=True, help="Folder containing T+ exports (e.g. 12.7数据)")
    parser.add_argument("--opening-dir", default=None, help="Optional folder containing T+ opening balance exports")
    parser.add_argument("--include-outlier", action="store_true", help="Include extreme 100M+ outlier payments")
    parser.add_argument("--verify-balances", action="store_true", help="Compare DB balances against T+ benchmark sheets")
    parser.add_argument("--dry-run", action="store_true", help="Roll back transaction after import")
    args = parser.parse_args()

    supported_data_patterns = (
        "费用.xlsx", "收入.xlsx", "费用单.xlsx", "付款单.xlsx", "收款单.xlsx", "收入单.xlsx", "进货单.xlsx",
        "*银行存取款*.xlsx", "*其他应收*.xlsx", "*其他应付*.xlsx",
        "*现金银行*期初*.xlsx", "*账号期初*.xlsx", "*往来*期初*.xlsx", "*应收应付期初*.xlsx",
    )
    supported_opening_patterns = ("*现金银行*期初*.xlsx", "*账号期初*.xlsx", "*往来*期初*.xlsx", "*应收应付期初*.xlsx")

    data_dir = Path(args.data_dir)
    if not data_dir.is_dir():
        parser.error(f"--data-dir 不存在或不是目录: {data_dir}")
    if find_file(data_dir, *supported_data_patterns, allow_multiple=True) is None:
        parser.error(f"--data-dir 目录下未找到任何受支持的 T+ 财务导入工作簿: {data_dir}")
    opening_dir = Path(args.opening_dir) if args.opening_dir else None
    if opening_dir is not None:
        if not opening_dir.is_dir():
            parser.error(f"--opening-dir 不存在或不是目录: {opening_dir}")
        if find_file(opening_dir, *supported_opening_patterns, allow_multiple=True) is None:
            parser.error(f"--opening-dir 目录下未找到任何受支持的 T+ 期初余额工作簿: {opening_dir}")

    with psycopg.connect(args.dsn) as conn:
        imp = FinanceImporter(conn, data_dir, opening_dir, args.include_outlier)
        imp.load_db_context()
        imp.import_categories()
        imp.import_openings()
        imp.import_purchase_bridge()
        imp.import_expenses()
        imp.import_payments()
        imp.import_receipts()
        imp.import_other_incomes()
        imp.import_supplementary_docs()

        print("Import summary:", dict(imp.stats))
        for w in imp.warnings:
            print("WARN:", w)

        mismatches = imp.verify_balances() if args.verify_balances else 0
        if args.dry_run:
            conn.rollback()
            print("DRY-RUN: transaction rolled back.")
        elif mismatches > 0:
            conn.rollback()
            print(f"ROLLED BACK: balance verification failed with {mismatches} mismatches.")
        else:
            conn.commit()
            print("COMMITTED successfully.")
        return 1 if mismatches > 0 else 0


if __name__ == "__main__":
    sys.exit(main())
