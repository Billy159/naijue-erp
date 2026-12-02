#!/usr/bin/env python3
"""Independent verifier: compares every canonical (warehouse_id, product_id, color_id, size_id)
cell in naijue_erp.inventory_balance against 2026-11-30 19:00 库存状况查询.xlsx
and verifies all 229 four-suit/pants A+B cells == 19:00 table.
Exits non-zero on ANY discrepancy.
"""
import argparse
import gzip
import json
import subprocess
import sys

PG_BIN = "/opt/naijue-erp/fresh35-combined-v1/runtime/pg/usr/lib/postgresql/17/bin/psql"
PG_LD = "/opt/naijue-erp/fresh35-combined-v1/runtime/pg/usr/lib/x86_64-linux-gnu:/opt/naijue-erp/fresh35-combined-v1/runtime/pg/lib/x86_64-linux-gnu"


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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bundle", required=True)
    ap.add_argument("--db-container", required=True)
    ap.add_argument("--db-port", type=int, required=True)
    args = ap.parse_args()

    with gzip.open(args.bundle, "rt", encoding="utf-8") as f:
        bundle = json.load(f)

    # Expected map from 19:00 workbook aggregated to canonical (warehouse_id, product_id, color_id, size_id) -> qty
    uids = bundle["uidTable"]
    expected = {
        (uids[wi], uids[pi], uids[ci], uids[zi]): int(qty)
        for wi, pi, ci, zi, qty in bundle["expectedCanonicalIdx"]
    }

    # Read actual per-(warehouse_id, product_id, color_id, size_id) aggregated across fits from DB
    raw_rows = psql_query(
        args.db_container, args.db_port,
        """
SELECT b.warehouse_id, s.product_id, s.color_id, s.size_id, sum(b.quantity)::bigint
FROM naijue_erp.inventory_balance b
JOIN naijue_erp.sku s ON s.id = b.sku_id
GROUP BY b.warehouse_id, s.product_id, s.color_id, s.size_id
HAVING sum(b.quantity) <> 0;
""",
    )
    actual = {}
    for line in raw_rows.splitlines():
        if not line.strip():
            continue
        wid, pid, cid, zid, qty_s = line.split("|")
        actual[(wid, pid, cid, zid)] = int(qty_s)

    # Full symmetric diff
    all_keys = set(expected.keys()) | set(actual.keys())
    diffs = []
    for k in sorted(all_keys):
        e = expected.get(k, 0)
        a = actual.get(k, 0)
        if e != a:
            diffs.append({"key": list(k), "expected": e, "actual": a, "diff": a - e})

    # Verify all 229 four-suit cells by exact (warehouse_id, skuA / skuB)
    raw_suit = psql_query(
        args.db_container, args.db_port,
        """
SELECT b.warehouse_id, b.sku_id, b.quantity::bigint
FROM naijue_erp.inventory_balance b
JOIN naijue_erp.sku s ON s.id = b.sku_id
JOIN naijue_erp.product p ON p.id = s.product_id
WHERE p.product_code IN ('510XF5395661','510XF5395663','510XK5399661','510XK5399663');
""",
    )
    suit_bal = {}
    for line in raw_suit.splitlines():
        if not line.strip():
            continue
        wid, sid, qty_s = line.split("|")
        suit_bal[(wid, sid)] = int(qty_s)

    suit_diffs = []
    for sc in bundle["suit229"]:
        wid = sc["warehouseId"]
        a_q = suit_bal.get((wid, sc["skuA"]), 0) if sc["skuA"] else 0
        b_q = suit_bal.get((wid, sc["skuB"]), 0) if sc["skuB"] else 0
        if a_q + b_q != sc["finalQty"] or a_q != sc["qtyA"] or b_q != sc["qtyB"]:
            suit_diffs.append({
                "key": [sc["warehouse"], sc["productCode"], sc["originalColor"], sc["size"]],
                "expectedTotal": sc["finalQty"],
                "expectedAB": [sc["qtyA"], sc["qtyB"]],
                "actualAB": [a_q, b_q],
            })

    report = {
        "dbContainer": args.db_container,
        "dbPort": args.db_port,
        "raw1900Cells": bundle["stock1900Meta"]["rawCellCount"],
        "expectedNonZeroCells": len(expected),
        "actualNonZeroCells": len(actual),
        "expectedTotalQty": sum(expected.values()),
        "actualTotalQty": sum(actual.values()),
        "diffCount": len(diffs),
        "suit229Checked": len(bundle["suit229"]),
        "suit229DiffCount": len(suit_diffs),
        "sampleDiffs": diffs[:10],
        "sampleSuitDiffs": suit_diffs[:10],
        "verdict": "PASS" if (len(diffs) == 0 and len(suit_diffs) == 0) else "FAIL",
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if report["verdict"] != "PASS":
        sys.exit(1)


if __name__ == "__main__":
    main()
