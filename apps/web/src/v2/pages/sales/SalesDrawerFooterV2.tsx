import { salesInputMoney } from '../../../sales/commands/form-model.ts';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import { salesExchangeSummary, salesQuantitySummary, salesSignedFlowSummary } from '../../../documents/sales-detail-summary.ts';
import { SalesDetailCategoryFooter } from './SalesCategoryCell.tsx';
import type { SalesEditableFooterStats } from './SalesEditableBodyV2.tsx';
import { formatMinorToYuan, isCurrentPureReturn } from './sales-v2-core.ts';

export function SalesDetailSkeletonV2({ label }: { label: string }) {
  return (
    <div className="td-skel-root" role="status" aria-label={label} aria-busy="true">
      <div className="td-doc-meta sales-meta-card">
        <div className="sales-meta-grid">
          {[4, 3, 5, 6, 6].map((span, i) => (
            <div key={i} className={`td-meta-field sales-span-${span}`}>
              <span className="nj-skel-bar" style={{ width: 48, height: 14 }} />
              <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
            </div>
          ))}
          <div className="td-meta-field sales-span-7">
            <span className="nj-skel-bar" style={{ width: 40, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="sales-span-5 sales-balance-roundoff-group">
            <div className="td-meta-field">
              <span className="nj-skel-bar" style={{ width: 52, height: 14 }} />
              <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
            </div>
            <div className="td-meta-field">
              <span className="nj-skel-bar" style={{ width: 32, height: 14 }} />
              <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
            </div>
          </div>
          <div className="td-meta-field sales-span-12">
            <span className="nj-skel-bar" style={{ width: 40, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
          <div className="td-meta-field sales-span-24">
            <span className="nj-skel-bar" style={{ width: 28, height: 14 }} />
            <span className="nj-skel-bar" style={{ width: '100%', height: 32 }} />
          </div>
        </div>
      </div>

      <div className="td-section-bar">
        <div className="td-section-title">
          <span className="nj-skel-bar" style={{ width: 72, height: 18 }} />
          <span className="nj-skel-bar" style={{ width: 56, height: 14 }} />
        </div>
        <span className="nj-skel-bar" style={{ width: 96, height: 32 }} />
      </div>

      <div className="td-skel-table">
        <div className="td-skel-thead sales-skel-grid">
          <span className="nj-skel-bar" style={{ width: 96, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 32, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 32, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 32, height: 13 }} />
          <span className="nj-skel-bar" style={{ width: 44, height: 13, marginLeft: 'auto' }} />
          <span className="nj-skel-bar" style={{ width: 28, height: 13, marginLeft: 'auto' }} />
          <span className="nj-skel-bar" style={{ width: 42, height: 13, marginLeft: 'auto' }} />
          <span className="nj-skel-bar" style={{ width: 48, height: 13, marginLeft: 'auto' }} />
          <span className="nj-skel-bar" style={{ width: 32, height: 13, marginLeft: 'auto' }} />
          <span className="nj-skel-bar" style={{ width: 52, height: 13, marginLeft: 'auto' }} />
          <span className="nj-skel-bar" style={{ width: 42, height: 13, marginLeft: 'auto' }} />
          <span className="nj-skel-bar" style={{ width: 40, height: 13, margin: '0 auto' }} />
        </div>
        {Array.from({ length: 6 }, (_, rowIdx) => (
          <div key={rowIdx} className="td-skel-tr sales-skel-grid">
            <span className="nj-skel-bar" style={{ width: `${62 + (rowIdx % 3) * 10}%`, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 40, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 34, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 36, height: 15 }} />
            <span className="nj-skel-bar" style={{ width: 28, height: 14, marginLeft: 'auto' }} />
            <span className="nj-skel-bar" style={{ width: 24, height: 15, marginLeft: 'auto' }} />
            <span className="nj-skel-bar" style={{ width: 48, height: 14, marginLeft: 'auto' }} />
            <span className="nj-skel-bar" style={{ width: 48, height: 14, marginLeft: 'auto' }} />
            <span className="nj-skel-bar" style={{ width: 30, height: 14, marginLeft: 'auto' }} />
            <span className="nj-skel-bar" style={{ width: 52, height: 15, marginLeft: 'auto' }} />
            <span className="nj-skel-bar" style={{ width: 58, height: 15, marginLeft: 'auto' }} />
            <span className="nj-skel-bar" style={{ width: 64, height: 14, margin: '0 auto' }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function SalesDrawerFooterV2(p: {
  activeMatrix: boolean;
  matrixBusinessType: 'SALE' | 'RETURN';
  footerStats: SalesEditableFooterStats;
  data: SalesDetailDto | undefined;
  autoEditPending: boolean;
}) {
  if (p.activeMatrix) {
    const m = p.footerStats.money;
    const qt = p.footerStats.qtyTotals;
    const isRet = p.matrixBusinessType === 'RETURN';

    return (
      <div className="td-footer">
        <div className="td-footer-left">
          <strong className="td-footer-total">
            {isRet
              ? `共 ${p.footerStats.styles} 款 · 退回 ${qt.incomingQty.toString()} 件`
              : `共 ${p.footerStats.styles} 款 · 合计 ${qt.netQty.toString()} 件`}
          </strong>
          {qt.giftQty !== 0n ? <span className="td-save-state">其中赠品 {qt.giftQty.toString()} 件</span> : null}
          <SalesDetailCategoryFooter summary={p.footerStats.categorySummary} />
          {m.unpricedRowCount > 0 ? <span className="td-save-state">（{m.unpricedRowCount} 款待填单价）</span> : null}
        </div>
        <div className="sales-footer-finance">
          {!isRet ? (
            <>
              <span className="sales-footer-metric">
                商品金额 <strong>¥{formatMinorToYuan(m.grossMinor)}</strong>
              </span>
              {m.discountInvalid ? (
                <span className="sales-footer-metric is-refund">
                  <strong>{m.orderDiscountMinor > m.grossMinor ? '抹零不能超过商品金额' : '抹零请填有效金额'}</strong>
                </span>
              ) : (
                <>
                  {m.orderDiscountMinor > 0n ? (
                    <span className="sales-footer-metric">
                      抹零 <strong>-¥{formatMinorToYuan(m.orderDiscountMinor)}</strong>
                    </span>
                  ) : null}
                  <span className={`sales-footer-metric ${m.netDueMinor < 0n ? 'is-refund' : 'is-net'}`}>
                    {m.netDueMinor < 0n ? '应退' : '应结'} <strong>¥{formatMinorToYuan(m.netDueMinor < 0n ? -m.netDueMinor : m.netDueMinor)}</strong>
                  </span>
                </>
              )}
            </>
          ) : (
            <span className="sales-footer-metric is-refund">
              <strong>{salesExchangeSummary(m.netDueMinor.toString())}</strong>
            </span>
          )}
        </div>
      </div>
    );
  }

  const h = p.data?.document.header;
  if (!p.data || !h) {
    return (
      <div className="td-footer">
        <span className="td-kbd-hint">{p.autoEditPending ? '正在准备销货单…' : '正在读取销货单…'}</span>
      </div>
    );
  }

  const pureReturn = isCurrentPureReturn(p.data);
  const units = p.data.document.lines.every((l): l is typeof l & { readonly isGift: boolean } => l.isGift !== null)
    ? salesQuantitySummary(p.data.document.lines)
    : null;
  const signedFlow = h.businessType === 'SALE' && p.data.document.lines.some(r => r.quantity.startsWith('-'))
    ? salesSignedFlowSummary(p.data.document.lines)
    : null;
  const totalQty = p.data.document.lines.reduce((sum, l) => sum + BigInt(l.quantity), 0n).toString();
  return (
    <div className="td-footer">
      <div className="td-footer-left">
        <strong className="td-footer-total">
          {h.businessType === 'SALE'
            ? `共 ${p.data.productSummary?.productCount ?? '—'} 款 · 合计 ${totalQty} 件`
            : `${pureReturn ? `退货 ${units?.incoming ?? '—'} 件` : `售出 ${units?.outgoing ?? '—'} 件 · 退回 ${units?.incoming ?? '—'} 件`}`}
        </strong>
        {signedFlow ? <span className="td-save-state">卖出 {signedFlow.sold} · 退回 {signedFlow.returned}</span> : null}
        {units && units.giftQuantity !== '0' ? <span className="td-save-state">赠品 {units.giftQuantity} 件</span> : null}
        <SalesDetailCategoryFooter summary={p.data.categorySummary} />
      </div>
      <div className="sales-footer-finance">
        {h.businessType === 'SALE' ? (
          <>
            <span className="sales-footer-metric">商品金额 <strong>¥{salesInputMoney(h.grossAmount)}</strong></span>
            {BigInt(h.orderDiscount) > 0n ? (
              <span className="sales-footer-metric">抹零 <strong>-¥{salesInputMoney(h.orderDiscount)}</strong></span>
            ) : null}
            <span className={`sales-footer-metric ${BigInt(h.netDue) < 0n ? 'is-refund' : 'is-net'}`}>
              {BigInt(h.netDue) < 0n ? '应退' : '应结'} <strong>¥{salesInputMoney(BigInt(h.netDue) < 0n ? (-BigInt(h.netDue)).toString() : h.netDue)}</strong>
            </span>
          </>
        ) : (
          <span className="sales-footer-metric is-refund"><strong>{salesExchangeSummary(h.netDue)}</strong></span>
        )}
      </div>
    </div>
  );
}
