import { useState } from 'react';
import { Tag } from '@arco-design/web-react';
import type { CurrentSalesReferenceItem } from '../../../../../../packages/application/src/current-form-ports.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { salesPaymentSummary } from '../../../app/runtime/documents/sales-payment-summary.ts';
import type { SalesDetailDto, SalesLineDto } from '../../../sales/contracts.ts';
import { salesHallLabel } from '../../../sales/historical-hall.ts';
import { HistoricalHallNote } from '../../../sales/historical-hall-note.tsx';
import { salesInputMoney } from '../../../sales/commands/form-model.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import {
  UiAlertBar,
  UiButton,
  UiDatePicker,
  UiFilterInput,
  UiModal,
  UiSelect,
} from '../../ui/index.ts';
import type { SalesLabelLineInput, SalesLabelModalRequest } from './SalesLabelModalV2.tsx';
import type { SalesViewedProductTarget } from './SalesProductSidePanelV2.tsx';
import {
  formatBalanceText,
  formatCreditLimitText,
  formatMinorToYuan,
  formatSalesReadOnlyDiscount,
  isCurrentPureReturn,
  isLegacyExchangeSale,
  parseSignedYuanToMinor,
  parseYuanToMinor,
} from './sales-v2-core.ts';
import type { V2SalesSession } from './session.ts';

const SCAN_BTN_ICON = (
  <svg className="td-scan-btn-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 7V5a2 2 0 0 1 2-2h2" />
    <path d="M17 3h2a2 2 0 0 1 2 2v2" />
    <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
    <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
    <path d="M7 12h10" />
  </svg>
);

export function SalesReadBodyV2(p: {
  data: SalesDetailDto;
  session: V2SalesSession;
  activeRowKey: string | null;
  scanOpen: boolean;
  canPrintLabels: boolean;
  preservingMode?: {
    readonly businessDate: string;
    readonly note: string;
    readonly busy: boolean;
    readonly canReassignHall: boolean;
    readonly pendingHallLabel?: string;
    readonly onBusinessDateChange: (nextDate: string) => void;
    readonly onNoteChange: (note: string) => void;
    readonly onApplyHallWarehouse: (hall: CurrentSalesReferenceItem, warehouse: CurrentSalesReferenceItem) => void;
  };
  stockHintsByLineId?: Readonly<Record<string, { readonly currentStock: string; readonly afterStock: string; readonly blocking: boolean }>>;
  onToggleScan: () => void;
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
  const typeDisplay = h.businessType === 'SALE' ? '销售' : pureReturn ? '退货' : '退货/换货';
  const orderDiscountMinor = BigInt(h.orderDiscount);
  const showRoundOffRead = h.businessType === 'SALE' && orderDiscountMinor > 0n;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: '1 1 0%', minHeight: 0 }}>
      <div className="td-doc-meta is-readonly sales-meta-card">
        <div className="sales-meta-grid">
          <div className="td-meta-field sales-span-4">
            <span className="td-meta-label">单据日期</span>
            {p.preservingMode ? (
              <UiDatePicker
                ariaLabel="单据日期"
                value={p.preservingMode.businessDate}
                allowClear={false}
                disabled={p.preservingMode.busy}
                onChange={p.preservingMode.onBusinessDateChange}
              />
            ) : (
              <div className="td-ro-val">{h.businessDate}</div>
            )}
          </div>
          <div className="td-meta-field sales-span-3">
            <span className="td-meta-label">业务类型</span>
            <div className={`td-ro-val${h.businessType !== 'SALE' ? ' sales-neg-num' : ''}`}>{typeDisplay}</div>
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
        {isVoid ? (
          <UiAlertBar tone="warning" label="已作废">
            此销货单已作废，仅可查看与打印，不支持修改、审核或打印吊牌。
          </UiAlertBar>
        ) : null}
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
              <strong>{h.businessType === 'SALE' ? '销售明细' : pureReturn ? '退货明细' : '退换货明细'}</strong>
              <span className="td-section-sub">共 {d.lines.length} 条</span>
            </div>
            <div className="td-section-actions">
              <UiButton
                type={p.scanOpen ? 'secondary' : 'primary'}
                className={p.scanOpen ? 'td-scan-trigger' : 'td-scan-primary-btn'}
                onClick={p.onToggleScan}
              >
                {SCAN_BTN_ICON}
                <span>{p.scanOpen ? '收起扫码记录' : '查看扫码记录'}</span>
              </UiButton>
            </div>
          </div>

          <div className="nj-matrix sales-sku-wrap">
            {d.lines.length === 0 ? (
              <div className="nj-matrix__empty">暂无商品明细</div>
            ) : (
              <div className={`nj-matrix__scroll${p.stockHintsByLineId && Object.keys(p.stockHintsByLineId).length > 0 ? ' has-cell-hints' : ''}`}>
                <table className="sales-sku-table">
                  <colgroup>
                    <col className="sales-sku-col-product" />
                    <col className="sales-sku-col-color" />
                    <col className="sales-sku-col-fit" />
                    <col className="sales-sku-col-size" />
                    <col className="sales-sku-col-qty" />
                    <col className="sales-sku-col-ref" />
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
                      <th className="is-right">数量</th>
                      <th className="is-right">零售价</th>
                      <th className="is-right">折扣</th>
                      <th className="is-right">成交单价</th>
                      <th className="is-right">金额</th>
                      <th className="is-center">操作</th>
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
                      const stockHint = p.stockHintsByLineId?.[line.id];

                      return (
                        <tr key={line.id} className={active ? 'is-active-view' : undefined}>
                          <td>
                            <div className="sales-sku-product-cell" title={name ? `${code} ${name}` : code}>
                              <span className="nj-mx-code">{code}</span>
                              {name ? <span className="nj-mx-name">{name}</span> : null}
                              {line.isGift === true ? <Tag size="small" color="arcoblue" className="sales-sku-gift-badge">赠品</Tag> : null}
                            </div>
                          </td>
                          <td title={color}>{color}</td>
                          <td title={fit}>{fit}</td>
                          <td title={size}>{size}</td>
                          <td className={`is-right nj-tabular${qtyNeg ? ' sales-neg-num' : ''}${stockHint ? ' nj-mx-cell-err' : ''}`}>
                            <div className="nj-field-err-wrap">
                              <span className="sales-sku-qty-ro">{line.quantity}</span>
                              {stockHint ? (
                                <span
                                  className={`nj-err-bubble nj-err-bubble--bottom nj-err-bubble--right${stockHint.blocking ? '' : ' nj-err-bubble--warning'}`}
                                  role="status"
                                  title={`当前库存 ${stockHint.currentStock} 件，审核后预计 ${stockHint.afterStock} 件`}
                                >
                                  当前库存 {stockHint.currentStock} 件
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td className="is-right nj-tabular">
                            <span className="sales-mx-ref-val">
                              {line.referencePrice != null ? salesInputMoney(line.referencePrice) : '—'}
                            </span>
                          </td>
                          <td className="is-right nj-tabular">
                            <span className="sales-mx-ref-val">{line.isGift === true ? '—' : (discountText ?? '—')}</span>
                          </td>
                          <td className="is-right nj-tabular">
                            <span className={line.isGift === true ? 'sales-mx-ref-val' : undefined}>
                              {salesInputMoney(line.dealPrice)}
                            </span>
                          </td>
                          <td className="is-right nj-tabular">
                            <span className={`sales-mx-amt-val${amtMinor < 0n ? ' is-negative' : ''}`}>
                              {formatMinorToYuan(amtMinor)}
                            </span>
                          </td>
                          <td className="is-center">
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
