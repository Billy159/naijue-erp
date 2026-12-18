import { useMemo, useState } from 'react';
import type { CurrentSalesReferenceItem } from '../../../../../../packages/application/src/current-form-ports.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { salesPaymentSummary } from '../../../documents/sales-payment-summary.ts';
import type { SalesDetailDto, SalesLineDto } from '../../../sales/contracts.ts';
import { salesHallLabel } from '../../../sales/historical-hall.ts';
import { HistoricalHallNote } from '../../../sales/historical-hall-note.tsx';
import { salesInputMoney } from '../../../sales/commands/form-model.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import {
  UiAlertBar,
  UiButton,
  UiFilterInput,
  UiModal,
  UiSelect,
  UiStatusTag,
} from '../../ui/index.ts';
import type {
  DocumentLabelLineInput as SalesLabelLineInput,
  DocumentLabelModalRequest as SalesLabelModalRequest,
} from '../labels/DocumentLabelModalHostV2.tsx';
import { SalesMinPriceTd, SalesStockTd } from './SalesPriceInputV2.tsx';
import type { SalesViewedProductTarget } from './SalesProductSidePanelV2.tsx';
import { findBelowMinimumDetailLines, type SalesStockCellInfo } from './sales-drawer-helpers.ts';
import {
  formatBalanceText,
  formatCreditLimitText,
  formatSalesReadOnlyDiscount,
  formatSalesTableMoney,
  isCurrentPureReturn,
  isLegacyExchangeSale,
  parseSignedYuanToMinor,
  parseYuanToMinor,
} from './sales-v2-core.ts';
import type { V2SalesSession } from './session.ts';

export function SalesReadBodyV2(p: {
  data: SalesDetailDto;
  session: V2SalesSession;
  activeRowKey: string | null;
  canPrintLabels: boolean;
  preservingMode?: {
    readonly note: string;
    readonly busy: boolean;
    readonly canReassignHall: boolean;
    readonly pendingHallLabel?: string;
    readonly onNoteChange: (note: string) => void;
    readonly onApplyHallWarehouse: (hall: CurrentSalesReferenceItem, warehouse: CurrentSalesReferenceItem) => void;
  };
  stockCellsByLineId?: Readonly<Record<string, SalesStockCellInfo>>;
  hideWholesalePrices?: boolean;
  hideMinimumPrice?: boolean;
  blockBelowMinimumApprove?: boolean;
  onViewProduct: (target: SalesViewedProductTarget) => void;
  onOpenRowLabel: (req: SalesLabelModalRequest) => void;
  onNotice: (msg: string) => void;
  denied: (error: HttpQueryError) => void;
}) {
  const { document: d, referenceNames: n } = p.data;
  const h = d.header;
  const isVoid = h.status === 'VOID';
  const pureReturn = isCurrentPureReturn(p.data);
  const retiredExchange = isLegacyExchangeSale(d);

  // Historical hall reassignment modal (V2 native, zero legacy dialog)
  const [hallModalOpen, setHallModalOpen] = useState(false);
  const [hallChoices, setHallChoices] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [whChoices, setWhChoices] = useState<readonly CurrentSalesReferenceItem[]>([]);
  const [pickedHall, setPickedHall] = useState<CurrentSalesReferenceItem | null>(null);
  const [pickedWh, setPickedWh] = useState<CurrentSalesReferenceItem | null>(null);
  const [hallLoading, setHallLoading] = useState(false);

  const openHallReassignModal = async () => {
    setHallModalOpen(true);
    setPickedHall(null);
    setPickedWh(null);
    setWhChoices([]);
    setHallLoading(true);
    try {
      const all: CurrentSalesReferenceItem[] = [];
      for (let page = 1; page <= 20; page++) {
        const res = await p.session.current.readSalesReferences({ kind: 'hall', hallId: null, search: '', page, pageSize: 20 }, p.session.scope.signal);
        all.push(...res.items);
        if (res.items.length < 20 || BigInt(page * 20) >= res.exactTotal) break;
      }
      setHallChoices(all);
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else p.onNotice('营业厅列表读取失败，请重试。');
    } finally {
      setHallLoading(false);
    }
  };

  const handlePickHallForReassign = async (hallId: string) => {
    const found = hallChoices.find(item => item.id === hallId) ?? null;
    setPickedHall(found);
    setPickedWh(null);
    if (!found) { setWhChoices([]); return; }
    setHallLoading(true);
    try {
      const all: CurrentSalesReferenceItem[] = [];
      for (let page = 1; page <= 20; page++) {
        const res = await p.session.current.readSalesReferences({
          kind: 'warehouse',
          hallId: entityId('hall', found.id),
          search: '',
          page,
          pageSize: 20,
        }, p.session.scope.signal);
        all.push(...res.items);
        if (res.items.length < 20 || BigInt(page * 20) >= res.exactTotal) break;
      }
      setWhChoices(all);
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
    } finally {
      setHallLoading(false);
    }
  };

  // Resolve SKU -> productId when viewing product archive from a read-only SKU row
  const handleViewReadLine = async (line: SalesLineDto) => {
    if (h.hallId === null) {
      p.onNotice('营业厅归属待核，暂不可按当前厅读取商品资料。');
      return;
    }
    try {
      const skus = await p.session.current.readSkuBatch({
        context: { kind: 'SALES', hallId: entityId('hall', h.hallId) },
        skuIds: [entityId('sku', line.skuId)],
      }, p.session.scope.signal);
      const actual = skus.find(item => item.id === line.skuId);
      if (!actual) {
        p.onNotice('原规格的当前商品身份尚未取得。');
        return;
      }
      p.onViewProduct({
        rowKey: line.id,
        productId: actual.productId,
        code: line.snapshot.productCode ?? actual.productCode,
        name: line.snapshot.productName ?? actual.productName,
      });
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
      else p.onNotice('商品资料未能读取，请重试。');
    }
  };

  const cp = p.data.customerPricing;
  const showBalance = Boolean(cp && (cp.isHallDefaultCustomer !== undefined ? !cp.isHallDefaultCustomer : cp.priceTier !== 'retail_price'));
  const balanceMinor = cp ? (parseSignedYuanToMinor(cp.balance) ?? 0n) : 0n;
  const limitMinor = cp?.creditLimit != null ? parseYuanToMinor(cp.creditLimit) : null;

  const settled = d.settlements.reduce((sum, row) => sum + (row.direction === 'RECEIVE' ? 1n : -1n) * BigInt(row.amount), 0n);
  const difference = BigInt(h.netDue) - settled;
  const paymentSummaryText = p.data.stockBasis === 'CUTOFF_HISTORY' && h.status === 'APPROVED' && h.approvedByAccountId === null && !d.settlements.length
    ? '收退款资料缺失'
    : salesPaymentSummary({
        grossMinor: h.grossAmount,
        netDueMinor: h.netDue,
        orderDiscountMinor: h.orderDiscount,
        settledMinor: settled.toString(),
        differenceMinor: difference.toString(),
        balanced: difference === 0n,
      });

  const hallDisplay = salesHallLabel(
    n.hallName,
    h.hallId,
    p.data.historicalHallEvidence,
    p.data.stockBasis === 'CUTOFF_HISTORY',
    p.data.historicalHallDiffersFromCurrent,
  );
  const hasNegLine = d.lines.some(r => /^-[1-9]\d*$/.test(r.quantity.trim()));
  const hasPosLine = d.lines.some(r => /^[1-9]\d*$/.test(r.quantity.trim()));
  const displayKind = h.businessType === 'SALE'
    ? (hasNegLine ? (hasPosLine ? 'MIXED' : 'RETURN') : 'SALE')
    : (hasPosLine ? 'MIXED' : (pureReturn || hasNegLine ? 'RETURN' : (h.businessType === 'EXCHANGE' ? 'MIXED' : 'RETURN')));
  const typeDisplay = displayKind === 'SALE' ? '销售' : displayKind === 'RETURN' ? '退货' : '销售含退';
  const orderDiscountMinor = BigInt(h.orderDiscount);
  const showRoundOffRead = h.businessType === 'SALE' && orderDiscountMinor > 0n;
  const showStockCol = h.status === 'DRAFT';
  const belowMinLineIds = useMemo(() => {
    if (isVoid) return new Set<string>();
    const nonRetailDetail = showBalance;
    if (!p.hideWholesalePrices && nonRetailDetail) return new Set<string>();
    return new Set(findBelowMinimumDetailLines(p.data).map(item => item.rowKey));
  }, [isVoid, showBalance, p.hideWholesalePrices, p.data]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: '1 1 0%', minHeight: 0 }}>
      <div className="td-doc-meta is-readonly sales-meta-card">
        <div className="sales-meta-grid">
          <div className="td-meta-field sales-span-4">
            <span className="td-meta-label">单据日期</span>
            <div className="td-ro-val">{h.businessDate}</div>
          </div>
          <div className="td-meta-field sales-span-3">
            <span className="td-meta-label">业务类型</span>
            <div className={`td-ro-val${displayKind !== 'SALE' ? ' sales-neg-num' : ''}`}>{typeDisplay}</div>
          </div>
          <div className="td-meta-field sales-span-5">
            <span className="td-meta-label">营业员</span>
            <div className="td-ro-val" title={n.salespersonName ?? ''}>{n.salespersonName ?? '—'}</div>
          </div>
          <div className="td-meta-field sales-span-6">
            <span className="td-meta-label">营业厅</span>
            <div className="td-ro-val" title={hallDisplay}>{hallDisplay}</div>
          </div>
          <div className="td-meta-field sales-span-6">
            <span className="td-meta-label">出库仓</span>
            <div className="td-ro-val" title={n.warehouseName ?? ''}>{n.warehouseName ?? '—'}</div>
          </div>

          <div className="td-meta-field sales-span-7">
            <span className="td-meta-label">客户</span>
            <div className="td-ro-val" title={n.customerName ?? ''}>{n.customerName ?? '—'}</div>
          </div>

          <div className={`sales-span-5 sales-balance-roundoff-group${showRoundOffRead ? '' : ' is-single'}`}>
            <div className="td-meta-field">
              <div className="sales-field-head">
                <span className="td-meta-label">客户余额</span>
                {showBalance && limitMinor !== null ? (
                  <span className="sales-credit-meta" title={`销售信用额度 ${formatCreditLimitText(limitMinor)}`}>
                    额度 {formatCreditLimitText(limitMinor)}
                  </span>
                ) : null}
              </div>
              <div className="sales-balance-slot is-readonly">
                {showBalance ? (
                  <strong className="sales-balance-val">{formatBalanceText(balanceMinor)}</strong>
                ) : (
                  <span className="sales-balance-muted">零售现结</span>
                )}
              </div>
            </div>

            {showRoundOffRead ? (
              <div className="td-meta-field">
                <span className="td-meta-label">抹零</span>
                <div className="td-ro-val nj-tabular">¥{salesInputMoney(h.orderDiscount)}</div>
              </div>
            ) : null}
          </div>

          <div className="td-meta-field sales-span-12">
            <div className="sales-field-head">
              <span className="td-meta-label">{pureReturn ? '退款' : '收款'}</span>
              {paymentSummaryText ? (
                <span className={`sales-payment-status ${difference === 0n ? 'is-balanced' : (difference < 0n && !pureReturn ? 'is-over' : 'is-unbalanced')}`}>
                  {paymentSummaryText}
                </span>
              ) : null}
            </div>
            <div className="sales-payment-read-list">
              {d.settlements.length > 0 ? d.settlements.map(row => {
                const name = p.data.settlementNames.find(item => item.settlementId === row.id);
                return (
                  <span key={row.id} className="sales-payment-read-item">
                    <span>{name?.methodNameSnapshot ?? '—'}</span>
                    <span>{name?.accountNameSnapshot ?? '—'}</span>
                    <strong className={row.direction === 'REFUND' ? 'is-negative' : undefined}>
                      {row.direction === 'REFUND' ? '-' : ''}¥{salesInputMoney(row.amount)}
                    </strong>
                  </span>
                );
              }) : (
                <span className="sales-payment-read-item">
                  <span>{p.data.stockBasis === 'CUTOFF_HISTORY' ? '未记录' : '挂账'}</span>
                  <strong>{p.data.stockBasis === 'CUTOFF_HISTORY' ? '—' : '¥0.00'}</strong>
                </span>
              )}
            </div>
          </div>

          <div className="td-meta-field sales-span-24">
            <span className="td-meta-label">备注</span>
            {p.preservingMode ? (
              <UiFilterInput
                aria-label="备注"
                value={p.preservingMode.note}
                disabled={p.preservingMode.busy}
                allowClear
                placeholder="输入本单备注（可选）"
                onChange={p.preservingMode.onNoteChange}
              />
            ) : (
              <div className={`td-ro-val${h.note?.trim() ? '' : ' is-muted'}`} title={h.note ?? ''}>
                {h.note?.trim() || '无备注'}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="td-alerts">
        {p.data.historicalHallEvidence ? (
          <HistoricalHallNote
            evidence={p.data.historicalHallEvidence}
            differsFromCurrent={p.data.historicalHallDiffersFromCurrent}
          />
        ) : null}
        {isVoid ? <UiAlertBar tone="warning" label="已删除">此销货单已删除，仅可查看历史记录，不支持修改、审核或打印吊牌。</UiAlertBar> : null}
        {retiredExchange ? (
          <UiAlertBar tone="info" label="历史换货">
            旧版换货记录只能查看，原商品、数量和金额不变。补发商品请另开销售单。
          </UiAlertBar>
        ) : null}
        {p.preservingMode ? (
          <UiAlertBar
            tone="warning"
            label="保留原始事实"
            actions={p.preservingMode.canReassignHall ? (
              <UiButton disabled={p.preservingMode.busy} onClick={() => void openHallReassignModal()}>
                调整营业厅 / 出库仓
              </UiButton>
            ) : undefined}
          >
            {h.hallId === null
              ? `营业厅归属待核；可保留原值修改备注，或明确选择有效厅仓后保存。${p.preservingMode.pendingHallLabel ? `（待保存：${p.preservingMode.pendingHallLabel}）` : ''}`
              : '部分历史价格或付款方式资料未完整记录；当前仅开放修改备注以保留全部原始财务事实。'}
          </UiAlertBar>
        ) : null}
      </div>

      <div className="td-stage">
        <div className="td-matrix-pane">
          <div className="td-section-bar">
            <div className="td-section-title">
              <strong>{displayKind === 'SALE' ? '销售明细' : displayKind === 'RETURN' ? '退货明细' : '销售含退明细'}</strong>
              <span className="td-section-sub">
                共 {d.lines.length} 条{showStockCol && n.warehouseName ? ` · 库存按「${n.warehouseName}」` : ''}
              </span>
            </div>
          </div>

          <div className="nj-matrix sales-sku-wrap">
            {d.lines.length === 0 ? (
              <div className="nj-matrix__empty">暂无商品明细</div>
            ) : (
              <div className="nj-matrix__scroll">
                <table className={`sales-sku-table${showStockCol ? '' : ' is-readonly-no-stock'}`}>
                  <colgroup>
                    <col className="sales-sku-col-product" />
                    <col className="sales-sku-col-color" />
                    <col className="sales-sku-col-fit" />
                    <col className="sales-sku-col-size" />
                    {showStockCol ? <col className="sales-sku-col-stock" /> : null}
                    <col className="sales-sku-col-qty" />
                    <col className="sales-sku-col-ref" />
                    {!p.hideMinimumPrice ? <col className="sales-sku-col-min" /> : null}
                    <col className="sales-sku-col-discount" />
                    <col className="sales-sku-col-price" />
                    <col className="sales-sku-col-amount" />
                    <col className="sales-sku-col-action-ro" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th>款号 / 商品名称</th>
                      <th>颜色</th>
                      <th>版型</th>
                      <th>尺码</th>
                      {showStockCol ? <th className="is-right sales-sku-grid-cell">可用库存</th> : null}
                      <th className="is-right sales-sku-grid-cell">数量</th>
                      <th className="is-right sales-sku-grid-cell">零售价</th>
                      {!p.hideMinimumPrice ? <th className="is-right sales-sku-grid-cell sales-sku-ref-head">最低售价</th> : null}
                      <th className="is-right sales-sku-grid-cell">折扣</th>
                      <th className="is-right sales-sku-grid-cell">成交单价</th>
                      <th className="is-right sales-sku-grid-cell">金额</th>
                      <th className="is-center sales-sku-grid-cell">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.lines.map(line => {
                      const code = line.snapshot.productCode ?? '未记录款号';
                      const name = line.snapshot.productName ?? '';
                      const color = line.snapshot.colorName ?? '—';
                      const fit = line.snapshot.fitName ?? '—';
                      const size = line.snapshot.sizeName ?? '—';
                      const qtyNeg = line.quantity.startsWith('-');
                      const amtMinor = BigInt(line.lineAmount);
                      const discountText = formatSalesReadOnlyDiscount(line);
                      const active = p.activeRowKey === line.id;
                      const stockCell = showStockCol ? p.stockCellsByLineId?.[line.id] : undefined;
                      const stockShort = Boolean(stockCell?.isShortage);
                      const whLabel = n.warehouseName ?? '当前出库仓';
                      const stockTooltip = !stockCell
                        ? undefined
                        : stockCell.isShortage
                          ? `${whLabel}当前库存 ${stockCell.currentStock} 件，审核后预计 ${stockCell.afterStock ?? stockCell.currentStock} 件`
                          : `${whLabel}当前可用库存 ${stockCell.currentStock} 件${stockCell.afterStock !== null ? `，本单后预计 ${stockCell.afterStock} 件` : ''}`;
                      const minRaw = p.data.lineMinimumPrices?.[line.id] ?? null;
                      const isBelowMin = belowMinLineIds.has(line.id);
                      const minDanger = isBelowMin && h.status === 'DRAFT' && Boolean(p.blockBelowMinimumApprove);

                      return (
                        <tr key={line.id} className={active ? 'is-active-view' : undefined}>
                          <td>
                            <div className="sales-sku-product-cell" title={name ? `${code} ${name}` : code}>
                              <span className="nj-mx-code">{code}</span>
                              {name ? <span className="nj-mx-name">{name}</span> : null}
                              {line.isGift === true ? <UiStatusTag tone="info" label="赠品" className="sales-sku-gift-badge" /> : null}
                            </div>
                          </td>
                          <td title={color}>{color}</td>
                          <td title={fit}>{fit}</td>
                          <td title={size}>{size}</td>
                          {showStockCol ? <SalesStockTd {...(stockCell ? { cell: stockCell } : {})} {...(stockTooltip ? { title: stockTooltip } : {})} /> : null}
                          <td
                            className={`is-right nj-tabular sales-sku-grid-cell${qtyNeg || stockCell?.blocking ? ' sales-neg-num' : stockShort ? ' sales-warn-num' : ''}`}
                            title={stockShort ? stockTooltip : undefined}
                          >
                            <span className="sales-sku-qty-ro">{line.quantity}</span>
                          </td>
                          <td className="is-right nj-tabular sales-sku-grid-cell">
                            <span className="sales-mx-ref-val">
                              {line.referencePrice != null ? formatSalesTableMoney(line.referencePrice) : '—'}
                            </span>
                          </td>
                          {!p.hideMinimumPrice ? (
                            <SalesMinPriceTd isGift={line.isGift === true} rawMinPrice={minRaw} isBelowMin={isBelowMin} danger={minDanger} />
                          ) : null}
                          <td className="is-right nj-tabular sales-sku-grid-cell">
                            <span className="sales-mx-ref-val">{line.isGift === true ? '—' : (discountText ?? '—')}</span>
                          </td>
                          <td
                            className="is-right nj-tabular sales-sku-grid-cell"
                            title={isBelowMin ? (p.hideMinimumPrice ? '低于销售底价' : minRaw ? `低于最低售价 ¥${minRaw}` : undefined) : undefined}
                          >
                            <span className={line.isGift === true ? 'sales-mx-ref-val' : minDanger ? 'sales-neg-num sales-sku-qty-ro' : isBelowMin ? 'sales-warn-num sales-sku-qty-ro' : undefined}>
                              {formatSalesTableMoney(line.dealPrice)}
                            </span>
                          </td>
                          <td className="is-right nj-tabular sales-sku-grid-cell">
                            <span className={`sales-mx-amt-val${amtMinor < 0n ? ' is-negative' : ''}`}>
                              {formatSalesTableMoney(amtMinor)}
                            </span>
                          </td>
                          <td className="is-center sales-sku-grid-cell">
                            <div className="nj-mx-row-actions">
                              <button
                                type="button"
                                className="nj-mx-link"
                                onClick={() => void handleViewReadLine(line)}
                              >
                                查看
                              </button>
                              {!isVoid && p.canPrintLabels ? (
                                <button
                                  type="button"
                                  className="nj-mx-link"
                                  onClick={() => {
                                    const lines: SalesLabelLineInput[] = [{
                                      skuId: line.skuId,
                                      productCode: code,
                                      productName: name,
                                      colorName: color,
                                      fitName: fit,
                                      sizeName: size,
                                      quantity: line.quantity,
                                    }];
                                    p.onOpenRowLabel({
                                      kind: 'row',
                                      title: `${code} ${color}/${fit}/${size}`,
                                      sessionScope: line.id,
                                      lines,
                                    });
                                  }}
                                >
                                  吊牌
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      <UiModal
        visible={hallModalOpen}
        title="调整营业厅和出库仓"
        width={480}
        onCancel={() => setHallModalOpen(false)}
        footer={
          <>
            <UiButton onClick={() => setHallModalOpen(false)}>取消</UiButton>
            <UiButton
              type="primary"
              disabled={!pickedHall || !pickedWh || pickedWh.hallId !== pickedHall.id}
              onClick={() => {
                if (pickedHall && pickedWh && p.preservingMode) {
                  p.preservingMode.onApplyHallWarehouse(pickedHall, pickedWh);
                  setHallModalOpen(false);
                }
              }}
            >
              采用所选厅仓
            </UiButton>
          </>
        }
      >
        <div className="td-modal-stack">
          <p className="td-modal-meta-line">原厅和仓库不会被自动补写。请选择有效的同厅组合，采用后点击顶部「保存」生效，原始取值依据继续保留。</p>
          <div className="td-meta-field">
            <span className="td-meta-label">营业厅</span>
            <UiSelect
              ariaLabel="调整后的营业厅"
              value={pickedHall?.id ?? ''}
              placeholder={hallLoading ? '正在读取…' : '选择营业厅'}
              disabled={hallLoading}
              choices={hallChoices.map(item => ({ value: item.id, label: item.name }))}
              onChange={id => void handlePickHallForReassign(id)}
            />
          </div>
          <div className="td-meta-field">
            <span className="td-meta-label">出库仓</span>
            <UiSelect
              ariaLabel="调整后的出库仓"
              value={pickedWh?.id ?? ''}
              placeholder={pickedHall ? '选择出库仓' : '请先选择营业厅'}
              disabled={!pickedHall || hallLoading}
              choices={whChoices.map(item => ({ value: item.id, label: item.name }))}
              onChange={id => setPickedWh(whChoices.find(item => item.id === id) ?? null)}
            />
          </div>
        </div>
      </UiModal>
    </div>
  );
}
