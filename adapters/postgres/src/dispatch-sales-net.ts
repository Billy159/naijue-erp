// 统一计算已审核销货净额：先按 (sales_id, product_id) 合并同行金额，再对未分摊正金额按剩余整单折让先乘后除分摊，消除同单同款 1/3 循环小数尾差
export function salesNetLinesCte(daysParam: `$${number}` | "analysis"): string {
  // 货品分析先圈定命中的整单，分摊完成后才过滤款号，避免同单其他款折让被挪到当前款。
  const bySku = daysParam === "analysis";
  const scope = bySku ? `sh.business_date BETWEEN $1::date AND $2::date
      AND sh.hall_id = ANY($3::uuid[])
      AND EXISTS (
        SELECT 1 FROM naijue_erp.sales_line hit
        JOIN naijue_erp.sku k ON k.id = hit.sku_id
        WHERE hit.sales_id = sh.id AND hit.is_current AND k.product_id = ANY($4::uuid[])
      )` : `sh.business_date >= ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date - (${daysParam}::int - 1))
      AND sh.business_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date`;
  const order = bySku ? "product_id, sku_id" : "product_id";
  return `sales_order_totals AS (
    SELECT sh.id AS sales_id, sh.hall_id,
           GREATEST(0, COALESCE(sh.order_discount, 0) - SUM(COALESCE(sl.allocated_discount, 0))) AS unalloc_discount,
           SUM(CASE WHEN sl.allocated_discount IS NULL AND sl.line_amount > 0 THEN sl.line_amount ELSE 0 END) AS unalloc_pos_sum,
           SUM(CASE WHEN sl.allocated_discount IS NULL THEN ABS(sl.line_amount) ELSE 0 END) AS unalloc_abs_sum,
           COUNT(*) FILTER (WHERE sl.allocated_discount IS NULL) AS unalloc_line_count
    FROM naijue_erp.sales_header sh
    JOIN naijue_erp.sales_line sl ON sl.sales_id = sh.id AND sl.is_current = true
    WHERE sh.status = 'APPROVED'
      AND ${scope}
    GROUP BY sh.id, sh.hall_id, sh.order_discount
  ),
  sales_prod_raw AS (
    SELECT ot.sales_id, ot.hall_id, s.product_id,
           ${bySku ? `s.id AS sku_id,
           BOOL_AND(COALESCE(sl.is_gift, false)) AS gift_only,
           SUM(CASE WHEN COALESCE(sl.is_gift, false) THEN 0 ELSE sl.quantity * snap.unit_cost END) AS snapshot_cost,
           COUNT(*) FILTER (WHERE NOT COALESCE(sl.is_gift, false) AND snap.unit_cost IS NULL) > 0 AS needs_fallback,
           SUM(CASE WHEN NOT COALESCE(sl.is_gift, false) AND snap.unit_cost IS NULL THEN sl.quantity ELSE 0 END) AS fallback_qty,` : ""}
           SUM(CASE WHEN COALESCE(sl.is_gift, false) THEN 0 ELSE sl.quantity END)::numeric AS quantity,
           SUM(sl.line_amount - COALESCE(sl.allocated_discount, 0)) AS base_net_amt,
           ot.unalloc_discount,
           CASE
             WHEN ot.unalloc_discount > 0 AND ot.unalloc_pos_sum > 0
             THEN SUM(CASE WHEN sl.allocated_discount IS NULL AND sl.line_amount > 0 THEN sl.line_amount ELSE 0 END)
             WHEN ot.unalloc_discount > 0 AND ot.unalloc_abs_sum > 0
             THEN SUM(CASE WHEN sl.allocated_discount IS NULL THEN ABS(sl.line_amount) ELSE 0 END)
             WHEN ot.unalloc_discount > 0 AND ot.unalloc_line_count > 0
             THEN (COUNT(*) FILTER (WHERE sl.allocated_discount IS NULL))::numeric
             ELSE 0::numeric
           END AS alloc_weight,
           CASE
             WHEN ot.unalloc_discount > 0 AND ot.unalloc_pos_sum > 0 THEN ot.unalloc_pos_sum
             WHEN ot.unalloc_discount > 0 AND ot.unalloc_abs_sum > 0 THEN ot.unalloc_abs_sum
             WHEN ot.unalloc_discount > 0 AND ot.unalloc_line_count > 0 THEN ot.unalloc_line_count::numeric
             ELSE 0::numeric
           END AS alloc_total
    FROM sales_order_totals ot
    JOIN naijue_erp.sales_line sl ON sl.sales_id = ot.sales_id AND sl.is_current = true
    JOIN naijue_erp.sku s ON s.id = sl.sku_id
    ${bySku ? "LEFT JOIN naijue_erp.sales_line_cost_snapshot snap ON snap.sales_line_id = sl.id AND $5::boolean AND snap.unit_cost IS NOT NULL AND snap.cost_source IS DISTINCT FROM 'MISSING'" : ""}
    GROUP BY ot.sales_id, ot.hall_id, ot.unalloc_discount, ot.unalloc_pos_sum, ot.unalloc_abs_sum, ot.unalloc_line_count, s.product_id${bySku ? ", s.id" : ""}
  ),
  sales_net_lines AS (
    SELECT hall_id, product_id, quantity,
           ${bySku ? "sales_id, sku_id, snapshot_cost, fallback_qty, needs_fallback, gift_only AS is_gift," : "false AS is_gift,"}
           base_net_amt
           - CASE
               WHEN unalloc_discount > 0 AND alloc_total > 0
               THEN div(SUM(alloc_weight) OVER (PARTITION BY sales_id ORDER BY ${order} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) * unalloc_discount * 200 + alloc_total, 2 * alloc_total) * 0.01::numeric
                  - div((SUM(alloc_weight) OVER (PARTITION BY sales_id ORDER BY ${order} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) - alloc_weight) * unalloc_discount * 200 + alloc_total, 2 * alloc_total) * 0.01::numeric
               ELSE 0
             END AS net_line_amt
    FROM sales_prod_raw
  )`;
}
