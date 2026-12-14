import { useEffect, useMemo, useState } from 'react';
import type { CurrentSalesReferenceItem } from '../../../../../../packages/application/src/current-form-ports.ts';
import { entityId } from '../../../../../../packages/domain/src/values.ts';
import { salesPaymentSummary } from '../../../app/runtime/documents/sales-payment-summary.ts';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import { salesHallLabel } from '../../../sales/historical-hall.ts';
import { HistoricalHallNote } from '../../../sales/historical-hall-note.tsx';
import { salesInputMoney } from '../../../sales/commands/form-model.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import {
  UiAlertBar,
  UiButton,
  UiCellLink,
  UiFilterInput,
  UiModal,
  UiSelect,
  UiSizeMatrix,
  type UiSizeMatrixExtraColumn,
  type UiSizeMatrixRow,
  type UiSizeMatrixSection,
} from '../../ui/index.ts';
import type { SalesLabelLineInput, SalesLabelModalRequest } from './SalesLabelModalV2.tsx';
import type { SalesViewedProductTarget } from './SalesProductSidePanelV2.tsx';
import {
  buildSalesReadOnlySections,
  formatBalanceText,
  formatCreditLimitText,
  formatMinorToYuan,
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
  splitActive?: boolean;
  canPrintLabels: boolean;
  preservingMode?: {
    readonly note: string;
    readonly busy: boolean;
    readonly canReassignHall: boolean;
    readonly pendingHallLabel?: string;
    readonly onNoteChange: (note: string) => void;
    readonly onApplyHallWarehouse: (hall: CurrentSalesReferenceItem, warehouse: CurrentSalesReferenceItem) => void;
  };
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

  const hasAnyDiscountRow = useMemo(() => d.lines.some(ln => ln.discountTenths != null), [d.lines]);
  const [showDiscountCols, setShowDiscountCols] = useState(hasAnyDiscountRow);
  useEffect(() => {
    if (hasAnyDiscountRow) setShowDiscountCols(true);
  }, [hasAnyDiscountRow]);

  const [headerCollapsed, setHeaderCollapsed] = useState(Boolean(p.splitActive));
  useEffect(() => {
    setHeaderCollapsed(Boolean(p.splitActive));
  }, [p.splitActive]);

  const openHallReassignModal = async () => {
    setHallModalOpen(true);
    setPickedHall(null);
    setPickedWh(null);
    setWhChoices([]);
    setHallLoading(true);
    try {
      const res = await p.session.current.readSalesReferences({ kind: 'hall', hallId: null, search: '', page: 1, pageSize: 20 }, p.session.scope.signal);
      setHallChoices(res.items);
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
      const res = await p.session.current.readSalesReferences({
        kind: 'warehouse',
        hallId: entityId('hall', found.id),
        search: '',
        page: 1,
        pageSize: 20,
      }, p.session.scope.signal);
      setWhChoices(res.items);
    } catch (err) {
      if (err instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(err.kind)) p.denied(err);
    } finally {
      setHallLoading(false);
    }
  };

  const readSections = useMemo(() => buildSalesReadOnlySections(p.data), [p.data]);
  const readRowByKey = useMemo(() => {
    const map = new Map<string, ReturnType<typeof buildSalesReadOnlySections>[number]['rows'][number]>();
    for (const sec of readSections) {
      for (const r of sec.rows) map.set(r.key, r);
    }
    return map;
  }, [readSections]);

  const matrixSections: UiSizeMatrixSection[] = useMemo(() => readSections.map(sec => ({
    sizeGroupId: sec.sizeGroupId,
    sizeGroupName: sec.sizeGroupName,
    sizes: sec.sizes,
    rows: sec.rows.map((r): UiSizeMatrixRow => ({
      key: r.key,
      productId: r.productId,
      productCode: r.productCode,
      productName: r.productName,
      color: r.color,
      fit: r.fit,
      quantities: r.quantities,
    })),
  })), [readSections]);

  const extraColumns: readonly UiSizeMatrixExtraColumn[] = useMemo(() => {
    const discountCols: UiSizeMatrixExtraColumn[] = showDiscountCols
      ? [
          {
            key: 'refPrice',
            title: '参考价',
            width: 56,
            align: 'right',
            placement: 'after-subtotal',
            render: row => {
              const r = readRowByKey.get(row.key);
              return <span className="sales-mx-ref-val">{r?.referencePrice != null ? salesInputMoney(r.referencePrice) : '—'}</span>;
            },
          },
          {
            key: 'discount',
            title: '折扣',
            width: 46,
            align: 'right',
            placement: 'after-subtotal',
            render: row => {
              const r = readRowByKey.get(row.key);
              if (!r) return null;
              if (r.isGift === true) return <span className="sales-mx-gift-tag">赠品</span>;
              return <span className="sales-mx-ref-val">{r.discountTenths != null ? `${r.discountTenths / 10}折` : '—'}</span>;
            },
          },
        ]
      : [];
    return [
      ...discountCols,
      {
        key: 'dealPrice',
        title: '成交单价',
        width: showDiscountCols ? 74 : 80,
        align: 'right',
        placement: 'after-subtotal',
        render: row => {
          const r = readRowByKey.get(row.key);
          if (!r) return null;
          const titleParts: string[] = [];
          if (r.referencePrice != null) titleParts.push(`参考价 ¥${salesInputMoney(r.referencePrice)}`);
          if (r.discountTenths != null) titleParts.push(`${r.discountTenths / 10}折`);
          return (
            <span className="nj-tabular" title={titleParts.length ? titleParts.join(' · ') : undefined}>
              {r.isGift === true ? <span className="sales-mx-gift-tag">赠品 0</span> : salesInputMoney(r.dealPrice)}
            </span>
          );
        },
      },
      {
        key: 'lineAmount',
        title: '金额',
        width: showDiscountCols ? 76 : 82,
        align: 'right',
        placement: 'after-subtotal',
        render: row => {
          const r = readRowByKey.get(row.key);
          if (!r) return null;
          return (
            <span className={`sales-mx-amt-val${r.rowAmountMinor < 0n ? ' is-negative' : ''}`}>
              {formatMinorToYuan(r.rowAmountMinor)}
            </span>
          );
        },
      },
    ];
  }, [readRowByKey, showDiscountCols]);

  // Resolve SKU -> productId when viewing product archive from a read-only row
  const handleViewReadRow = async (row: UiSizeMatrixRow) => {
    const r = readRowByKey.get(row.key);
    if (!r || !r.lines.length) return;
    if (h.hallId === null) {
      p.onNotice('营业厅归属待核，暂不可按当前厅读取商品资料。');
      return;
    }
    const skuId = r.lines[0]!.skuId;
    try {
      const skus = await p.session.current.readSkuBatch({
        context: { kind: 'SALES', hallId: entityId('hall', h.hallId) },
        skuIds: [entityId('sku', skuId)],
      }, p.session.scope.signal);
      const actual = skus.find(item => item.id === skuId);
      if (!actual) {
        p.onNotice('原规格的当前商品身份尚未取得。');
        return;
      }
      p.onViewProduct({ rowKey: row.key, productId: actual.productId, code: row.productCode, name: row.productName });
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
      {headerCollapsed ? (
        <div className="sales-meta-collapsed">
          <div className="sales-meta-collapsed-items">
            <strong>{h.businessDate}</strong>
            <span className="sales-meta-collapsed-sep">/</span>
            <span className={h.businessType !== 'SALE' ? 'sales-neg-num' : undefined}>{typeDisplay}</span>
            <span className="sales-meta-collapsed-sep">/</span>
            <span>{hallDisplay}</span>
            <span className="sales-meta-collapsed-sep">/</span>
            <span>{n.customerName ?? '—'}</span>
            <span className="sales-meta-collapsed-sep">/</span>
            <span>{n.warehouseName ?? '—'}</span>
            {paymentSummaryText ? (
              <>
                <span className="sales-meta-collapsed-sep">/</span>
                <span className={`sales-payment-status ${difference === 0n ? 'is-balanced' : 'is-unbalanced'}`}>{paymentSummaryText}</span>
              </>
            ) : null}
          </div>
          <UiCellLink onClick={() => setHeaderCollapsed(false)}>展开表头</UiCellLink>
        </div>
      ) : (
        <div className="td-doc-meta is-readonly">
          <div className="sales-meta-grid-12">
            <div className="td-meta-field sales-col-2">
              <span className="td-meta-label">单据日期</span>
              <div className="td-ro-val">{h.businessDate}</div>
            </div>
            <div className="td-meta-field sales-col-2">
              <span className="td-meta-label">业务类型</span>
              <div className={`td-ro-val${h.businessType !== 'SALE' ? ' sales-neg-num' : ''}`}>{typeDisplay}</div>
            </div>
            <div className="td-meta-field sales-col-2">
              <span className="td-meta-label">营业厅</span>
              <div className="td-ro-val" title={hallDisplay}>{hallDisplay}</div>
            </div>
            <div className="td-meta-field sales-col-2">
              <span className="td-meta-label">营业员</span>
              <div className="td-ro-val" title={n.salespersonName ?? ''}>{n.salespersonName ?? '—'}</div>
            </div>
            <div className="td-meta-field sales-col-2">
              <span className="td-meta-label">客户</span>
              <div className="td-ro-val" title={n.customerName ?? ''}>{n.customerName ?? '—'}</div>
            </div>
            <div className="td-meta-field sales-col-2">
              <span className="td-meta-label">出库仓</span>
              <div className="td-ro-val" title={n.warehouseName ?? ''}>{n.warehouseName ?? '—'}</div>
            </div>

            {showBalance ? (
              <div className="td-meta-field sales-col-2">
                <div className="sales-balance-label-row">
                  <span className="td-meta-label">客户余额</span>
                  {limitMinor !== null ? <span className="sales-credit-meta">额度 {formatCreditLimitText(limitMinor)}</span> : null}
                </div>
                <div className="td-ro-val">{formatBalanceText(balanceMinor)}</div>
              </div>
            ) : null}

            {showRoundOffRead ? (
              <div className="td-meta-field sales-col-2">
                <span className="td-meta-label">抹零</span>
                <div className="td-ro-val nj-tabular">¥{salesInputMoney(h.orderDiscount)}</div>
              </div>
            ) : null}

            <div className={`td-meta-field ${showBalance && showRoundOffRead ? 'sales-col-5' : (showBalance || showRoundOffRead) ? 'sales-col-6' : 'sales-col-7'}`}>
              <div className="sales-payment-head">
                <span className="td-meta-label">{pureReturn ? '退款' : '收款'}</span>
                {paymentSummaryText ? (
                  <span className={`sales-payment-status ${difference === 0n ? 'is-balanced' : 'is-unbalanced'}`}>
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

            <div className={`td-meta-field ${showBalance && showRoundOffRead ? 'sales-col-3' : (showBalance || showRoundOffRead) ? 'sales-col-4' : 'sales-col-5'}`}>
              <div className="sales-payment-head">
                <span className="td-meta-label">备注</span>
                {p.splitActive ? <UiCellLink onClick={() => setHeaderCollapsed(true)}>收起表头</UiCellLink> : null}
              </div>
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
      )}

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
              {matrixSections.length > 0 ? <span className="td-section-sub">{matrixSections.length} 个尺码组</span> : null}
            </div>
            <div className="td-section-actions">
              <UiButton onClick={() => setShowDiscountCols(v => !v)}>
                {showDiscountCols ? '收起折扣列' : '显示折扣列'}
              </UiButton>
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

          <UiSizeMatrix
            className={`sales-matrix${showDiscountCols ? ' has-discount-cols' : ''}`}
            editable={false}
            allowNegative
            extraColumns={extraColumns}
            sections={matrixSections}
            {...(p.activeRowKey ? { activeRowKey: p.activeRowKey } : {})}
            printRowLabelText="吊牌"
            {...(!isVoid && p.canPrintLabels
              ? {
                  onPrintRowLabel: row => {
                    const r = readRowByKey.get(row.key);
                    if (!r) return;
                    const lines: SalesLabelLineInput[] = r.lines.map(ln => ({
                      skuId: ln.skuId,
                      productCode: ln.snapshot.productCode ?? r.productCode,
                      productName: ln.snapshot.productName ?? r.productName,
                      colorName: ln.snapshot.colorName ?? r.color,
                      fitName: ln.snapshot.fitName ?? r.fit,
                      sizeName: ln.snapshot.sizeName ?? '',
                      quantity: ln.quantity,
                    }));
                    p.onOpenRowLabel({
                      kind: 'row',
                      title: `${r.productCode} ${r.color}/${r.fit}`,
                      sessionScope: row.key,
                      lines,
                    });
                  },
                }
              : {})}
            onViewProduct={row => { void handleViewReadRow(row); }}
          />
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
