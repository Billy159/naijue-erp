import { useMemo } from 'react';
import { Switch } from '@arco-design/web-react';
import { purchaseDocumentOutput } from '../../../components/document-output-contracts.ts';
import { formatSlipSubtotalLabel, type SlipPrintDocument, type SlipRenderedPage } from '../../../components/slip-print.ts';
import type { PurchaseDetailDto } from '../../../purchases/contracts.ts';
import { UiFilterInput, UiSlipPrintModalShell } from '../../ui/index.ts';

function PurchaseSlipPagePreview(p: {
  slip: SlipPrintDocument;
  page: SlipRenderedPage;
  title: string;
  meta: readonly { readonly label: string; readonly value: string }[];
  voidBanner: string | null;
  showPrice: boolean;
  offsetXMm: number;
  offsetYMm: number;
}) {
  const headerSizes = p.page.headerSizes.length > 0
    ? p.page.headerSizes
    : ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '无尺码'];
  const pxPerMm = 860 / 241;
  const tx = (p.offsetXMm * pxPerMm).toFixed(1);
  const ty = (p.offsetYMm * pxPerMm).toFixed(1);
  const subtotalLabel = formatSlipSubtotalLabel(p.slip, p.page, p.showPrice);
  const fmtHead = (s: string) => (s.includes('\n') ? s : s.replace('/', '/\n'));

  return (
    <div className="nj-theme nj-slip-canvas">
      <article className="nj-slip-sheet" aria-label={`进货单第 ${p.page.pageIndex + 1} 页针式联单打印预览`}>
        <div className="nj-slip-guide is-left" aria-hidden="true"><span>左禁打区 17mm</span></div>
        <div className="nj-slip-guide is-right" aria-hidden="true"><span>右安全留白 44mm</span></div>
        <div className="nj-slip-printable" style={{ transform: `translate(${tx}px, ${ty}px)` }}>
          <div className="nj-slip-head">
            <h4 className="nj-slip-title">{p.title}</h4>
            <span className="nj-slip-pager">第 {p.page.pageIndex + 1} / {p.page.totalPages} 页</span>
          </div>
          {p.voidBanner ? <div className="nj-slip-void">{p.voidBanner}</div> : null}
          <div className="nj-slip-meta">
            {p.meta.map(it => (
              <div key={it.label} className="nj-slip-meta-item" title={it.value}>
                <strong>{it.label}：</strong><span>{it.value || '—'}</span>
              </div>
            ))}
          </div>
          <table className={`nj-slip-table pu-slip-table${p.showPrice ? ' has-price' : ''}`}>
            <colgroup>
              <col className="nj-slip-c-seq" />
              <col className="nj-slip-c-name" />
              <col className="nj-slip-c-code" />
              <col className="nj-slip-c-spec" />
              {headerSizes.map((_, i) => <col key={i} className="nj-slip-c-size" />)}
              <col className="nj-slip-c-qty" />
              {p.showPrice ? <><col className="pu-slip-c-price" /><col className="pu-slip-c-amount" /></> : null}
            </colgroup>
            <thead>
              <tr>
                <th>序</th><th>存货名称</th><th>款号</th><th>颜色/版型</th>
                {headerSizes.map((s, i) => <th key={i} className="nj-slip-size-th">{fmtHead(s)}</th>)}
                <th>数量</th>{p.showPrice ? <><th>单价</th><th>金额</th></> : null}
              </tr>
            </thead>
            <tbody>
              {p.page.entries.length === 0 ? (
                <tr><td colSpan={5 + headerSizes.length + (p.showPrice ? 2 : 0)} className="nj-slip-empty">没有已记录明细</td></tr>
              ) : (
                p.page.entries.map((entry, idx) => entry.kind === 'group' ? (
                  <tr key={`g-${idx}`} className="nj-slip-group-row">
                    <td colSpan={4} className="is-left">尺码组切换：{entry.label}</td>
                    {headerSizes.map((_, i) => <td key={i} className="nj-slip-size-th">{fmtHead(entry.sizes[i] ?? '')}</td>)}
                    <td>小计</td>{p.showPrice ? <><td>单价</td><td>金额</td></> : null}
                  </tr>
                ) : (
                  <tr key={`r-${idx}`}>
                    <td>{entry.seq}</td>
                    <td className="is-left" title={entry.row.productName}>{entry.row.productName}</td>
                    <td title={entry.row.productCode}>{entry.row.productCode}</td>
                    <td title={entry.row.colorLabel}>{entry.row.colorLabel}</td>
                    {headerSizes.map((_, i) => <td key={i}>{entry.row.quantities[i] || ''}</td>)}
                    <td className="is-bold">{entry.row.rowQuantity}</td>
                    {p.showPrice ? <><td>{entry.row.unitPrice ?? ''}</td><td>{entry.row.rowAmount ?? ''}</td></> : null}
                  </tr>
                ))
              )}
              <tr className="nj-slip-total-row">
                <td colSpan={4 + headerSizes.length} className="is-right">{subtotalLabel}</td>
                <td className="is-bold">{p.page.pageQuantity}</td>
                {p.showPrice ? <><td /><td className="is-bold">{p.page.pageAmountText ?? ''}</td></> : null}
              </tr>
            </tbody>
          </table>
          {p.page.isLastPage && p.slip.purchase ? (
            <div className="nj-slip-foot">
              <span><strong>数量汇总：</strong>{p.slip.purchase.qtySummaryText}</span>
              {p.showPrice ? <span><strong>应付净额：</strong>¥{p.slip.purchase.totalAmountText}</span> : null}
            </div>
          ) : null}
        </div>
      </article>
    </div>
  );
}

export function PurchaseSlipPrintModalV2(p: {
  visible: boolean;
  detail: PurchaseDetailDto | null;
  onClose: () => void;
}) {
  const output = useMemo(() => (p.visible && p.detail ? purchaseDocumentOutput(p.detail) : null), [p.visible, p.detail]);
  const resetKey = `${p.detail?.document.header.id ?? ''}:${p.detail?.document.header.version ?? 0}`;

  return (
    <UiSlipPrintModalShell
      visible={p.visible}
      modalTitle="进货单打印预览"
      iframeTitle="进货单打印内容"
      output={output}
      resetKey={resetKey}
      rowsPerPageField="purchaseRowsPerPage"
      maxRowsPerPage={20}
      customSettingsHeading="4. 单据抬头与金额显示"
      renderCustomSettings={(config, patchConfig) => (
        <>
          <UiFilterInput
            value={config.purchaseTitle}
            onChange={purchaseTitle => patchConfig({ purchaseTitle })}
            allowClear
            aria-label="进货单抬头"
          />
          <label className="pu-slip-switch-row">
            <span>隐藏进货单价与金额</span>
            <Switch size="small" checked={config.hidePurchasePrice} onChange={hidePurchasePrice => patchConfig({ hidePurchasePrice })} />
          </label>
        </>
      )}
      renderPages={({ slip, pages, config, title, voidBanner, metaItems }) =>
        pages.map(pg => (
          <PurchaseSlipPagePreview
            key={pg.pageIndex}
            slip={slip}
            page={pg}
            title={title}
            meta={metaItems}
            voidBanner={voidBanner}
            showPrice={!config.hidePurchasePrice}
            offsetXMm={config.offsetXMm}
            offsetYMm={config.offsetYMm}
          />
        ))
      }
      onClose={p.onClose}
    />
  );
}
