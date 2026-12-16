import { useMemo } from 'react';
import { salesDocumentOutput } from '../../../components/document-output-contracts.ts';
import { formatSlipSubtotalLabel, type SlipPrintDocument, type SlipRenderedPage } from '../../../components/slip-print.ts';
import type { SalesDetailDto } from '../../../sales/contracts.ts';
import { UiFilterInput, UiSlipPrintModalShell, UiSwitch } from '../../ui/index.ts';

function SalesSlipSheetPreview(p: {
  title: string;
  meta: readonly { readonly label: string; readonly value: string }[];
  slip: SlipPrintDocument;
  page: SlipRenderedPage;
  showPrice: boolean;
  voidNotice: string | null;
  addressText: string | null;
  offsetXMm: number;
  offsetYMm: number;
}) {
  const { page, slip, showPrice } = p;
  const headerSizes = page.headerSizes.length > 0
    ? page.headerSizes
    : Array.from({ length: slip.slotCount }, (_, i) => (i === slip.slotCount - 1 ? '无尺码' : ''));
  const slotCount = headerSizes.length;
  const pxPerMm = 840 / 241;
  const tx = (p.offsetXMm * pxPerMm).toFixed(1);
  const ty = (p.offsetYMm * pxPerMm).toFixed(1);
  const totalCols = 4 + slotCount + 1 + (showPrice ? 2 : 0);

  return (
    <div className="nj-theme nj-slip-canvas">
      <article className="nj-slip-sheet" aria-label="241×140mm 销货单针式联单打印预览">
        <div className="nj-slip-guide is-left" aria-hidden="true"><span>左禁打区 17mm</span></div>
        <div className="nj-slip-guide is-right" aria-hidden="true"><span>右安全留白 44mm</span></div>

        <div className="nj-slip-printable" style={{ transform: `translate(${tx}px, ${ty}px)` }}>
          <div className="nj-slip-head">
            <h4 className="nj-slip-title">{p.title}</h4>
            <span className="nj-slip-pager">第 {page.pageIndex + 1} / {page.totalPages} 页</span>
          </div>

          {p.voidNotice ? <div className="nj-slip-void">{p.voidNotice}</div> : null}

          <div className="nj-slip-meta">
            {p.meta.map(item => (
              <div key={item.label} className="nj-slip-meta-item" title={item.value}>
                <strong>{item.label}：</strong>
                <span>{item.value || '—'}</span>
              </div>
            ))}
          </div>

          {page.isGoodsPage ? (
            <table className="nj-slip-table">
              <colgroup>
                <col className="sales-slip-c-seq" />
                <col className="sales-slip-c-name" />
                <col className="sales-slip-c-code" />
                <col className="sales-slip-c-spec" />
                {headerSizes.map((_, i) => <col key={i} className="sales-slip-c-size" />)}
                <col className="sales-slip-c-qty" />
                {showPrice ? <col className="sales-slip-c-price" /> : null}
                {showPrice ? <col className="sales-slip-c-amount" /> : null}
              </colgroup>
              <thead>
                <tr>
                  <th>序</th><th>存货名称</th><th>款号</th><th>颜色/版型</th>
                  {headerSizes.map((s, i) => <th key={i} className="nj-slip-size-th">{s}</th>)}
                  <th>数量</th>
                  {showPrice ? <th>单价</th> : null}
                  {showPrice ? <th>金额</th> : null}
                </tr>
              </thead>
              <tbody>
                {page.entries.length === 0 ? (
                  <tr><td colSpan={totalCols} className="nj-slip-empty">没有已记录明细</td></tr>
                ) : (
                  page.entries.map((entry, idx) =>
                    entry.kind === 'group' ? (
                      <tr key={`g-${idx}`} className="nj-slip-group-row">
                        <td colSpan={4} className="is-left">尺码组切换：{entry.label}</td>
                        {entry.sizes.map((s, i) => <td key={i} className="nj-slip-size-th">{s}</td>)}
                        <td>小计</td>
                        {showPrice ? <td>单价</td> : null}
                        {showPrice ? <td>金额</td> : null}
                      </tr>
                    ) : (
                      <tr key={`r-${idx}`}>
                        <td>{entry.seq}</td>
                        <td className="is-left" title={entry.row.productName}>{entry.row.productName}</td>
                        <td title={entry.row.productCode}>{entry.row.productCode}</td>
                        <td title={entry.row.colorLabel}>{entry.row.colorLabel}</td>
                        {entry.row.quantities.map((q, i) => <td key={i}>{q || ''}</td>)}
                        <td className="is-bold">{entry.row.rowQuantity}</td>
                        {showPrice ? <td>{entry.row.unitPrice ?? ''}</td> : null}
                        {showPrice ? <td>{entry.row.rowAmount ?? ''}</td> : null}
                      </tr>
                    ),
                  )
                )}
                <tr className="nj-slip-total-row">
                  <td colSpan={4 + slotCount} className="is-right">
                    {formatSlipSubtotalLabel(slip, page, showPrice)}
                  </td>
                  <td className="is-bold">{page.pageQuantity}</td>
                  {showPrice ? <td /> : null}
                  {showPrice ? <td className="is-bold">{page.pageAmountText ?? ''}</td> : null}
                </tr>
              </tbody>
            </table>
          ) : null}

          {showPrice && slip.sales && (page.settlements.length > 0 || page.isLastPage) ? (
            <>
              {!page.isGoodsPage ? <div className="sales-slip-cont-title">收退款明细（续页）</div> : null}
              <div className="sales-slip-extra">
                {page.settlements.length > 0 ? (
                  <table className="sales-slip-settle-table">
                    <thead>
                      <tr>
                        <th style={{ width: '12%' }}>序号</th>
                        <th style={{ width: '24%' }}>结算方式</th>
                        <th>账号名称</th>
                        <th style={{ width: '26%' }}>收款金额</th>
                      </tr>
                    </thead>
                    <tbody>
                      {page.settlements.map((s, idx) => (
                        <tr key={idx}>
                          <td>{s.seq}</td>
                          <td>{s.methodName}</td>
                          <td>{s.accountName}</td>
                          <td>{s.amountText}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : <div />}

                {page.isLastPage ? (
                  <div className="sales-slip-amount-box">
                    <div>整单商品金额：<strong>{slip.sales.grossAmountText}</strong></div>
                    <div>
                      抹零优惠：<strong>{slip.sales.orderDiscountText}</strong>
                      {'　'}应结金额：<strong>{slip.sales.netDueText}</strong>
                    </div>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}

          {p.addressText ? <div className="sales-slip-address" title={p.addressText}>{p.addressText}</div> : null}
        </div>
      </article>
    </div>
  );
}

export function SalesSlipPrintModalV2(p: {
  visible: boolean;
  detail: SalesDetailDto | null;
  onClose: () => void;
}) {
  const output = useMemo(() => (p.visible && p.detail ? salesDocumentOutput(p.detail) : null), [p.visible, p.detail]);
  const resetKey = `${p.detail?.document.header.id ?? ''}:${p.detail?.document.header.version ?? 0}`;

  return (
    <UiSlipPrintModalShell
      visible={p.visible}
      modalTitle="销货单打印预览"
      iframeTitle="销货单打印内容"
      output={output}
      resetKey={resetKey}
      rowsPerPageField="salesRowsPerPage"
      maxRowsPerPage={15}
      customSettingsHeading="4. 单据抬头与内容"
      renderCustomSettings={(config, patchConfig) => (
        <>
          <UiFilterInput
            value={config.salesTitle}
            onChange={salesTitle => patchConfig({ salesTitle })}
            allowClear
            aria-label="销货单抬头"
          />
          <div className="sales-slip-switch-row">
            <span>隐藏价格、金额与收款</span>
            <UiSwitch
              size="small"
              ariaLabel="隐藏价格、金额与收款"
              checked={config.hideSalesPrice}
              onChange={hideSalesPrice => patchConfig({ hideSalesPrice })}
            />
          </div>
          <div className="sales-slip-switch-row">
            <span>显示底部地址与电话</span>
            <UiSwitch
              size="small"
              ariaLabel="显示底部地址与电话"
              checked={config.showAddress}
              onChange={showAddress => patchConfig({ showAddress })}
            />
          </div>
          {config.showAddress ? (
            <UiFilterInput
              value={config.addressText}
              onChange={addressText => patchConfig({ addressText })}
              allowClear
              aria-label="联单底部地址"
            />
          ) : null}
        </>
      )}
      renderPages={({ slip, pages, config, title, voidBanner, metaItems }) => {
        const showPrice = !config.hideSalesPrice;
        const addressText = config.showAddress && config.addressText.trim() ? config.addressText.trim() : null;
        return pages.map(pg => (
          <SalesSlipSheetPreview
            key={pg.pageIndex}
            title={title}
            meta={metaItems}
            slip={slip}
            page={pg}
            showPrice={showPrice}
            voidNotice={voidBanner}
            addressText={addressText}
            offsetXMm={config.offsetXMm}
            offsetYMm={config.offsetYMm}
          />
        ));
      }}
      onClose={p.onClose}
    />
  );
}
