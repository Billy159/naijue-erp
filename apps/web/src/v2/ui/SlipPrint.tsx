import React from 'react';

export interface UiSlipPrintMeta {
  label: string;
  value: string;
}

export interface UiSlipPrintRow {
  key: string;
  seq?: string | number;
  productName: string;
  productCode: string;
  spec: string;
  quantities: readonly (string | number)[];
  rowTotal: number;
}

export interface UiSlipPrintSection {
  sizeGroupId: string;
  sizeGroupName: string;
  sizes: readonly string[];
  rows: readonly UiSlipPrintRow[];
}

export interface UiSlipPrintPreviewProps {
  title: string;
  meta: readonly UiSlipPrintMeta[];
  sections: readonly UiSlipPrintSection[];
  totalQuantity: number;
  pageNumber?: number;
  totalPages?: number;
  pageTotalQuantity?: number;
  showDocumentFooter?: boolean;
  summaryText?: string;
  voidNotice?: string;
  rowsPerPage?: number;
  offsetXMm?: number;
  offsetYMm?: number;
  className?: string;
}

export function UiSlipPrintPreview({
  title,
  meta,
  sections,
  totalQuantity,
  pageNumber = 1,
  totalPages = 1,
  pageTotalQuantity,
  showDocumentFooter = true,
  summaryText,
  voidNotice,
  rowsPerPage = 10,
  offsetXMm = 0,
  offsetYMm = 0,
  className = '',
}: UiSlipPrintPreviewProps) {
  const firstSec = sections[0];
  const headerSizes = firstSec ? firstSec.sizes : ['160/XS', '165/S', '170/M', '175/L', '180/XL', '185/2XL', '190/3XL', '195/4XL', '200/5XL', '205/6XL', '无尺码'];
  const slotCount = headerSizes.length;
  const pxPerMm = 860 / 241;
  const tx = (offsetXMm * pxPerMm).toFixed(1);
  const ty = (offsetYMm * pxPerMm).toFixed(1);

  let seq = 0;
  let renderedRows = 0;

  return (
    <div className={`nj-theme nj-slip-canvas ${className}`}>
      <article className="nj-slip-sheet" aria-label="241×140mm 针式联单打印预览">
        <div className="nj-slip-guide is-left" aria-hidden="true">
          <span>左禁打区 17mm</span>
        </div>
        <div className="nj-slip-guide is-right" aria-hidden="true">
          <span>右安全留白 44mm</span>
        </div>

        <div
          className="nj-slip-printable"
          style={{ transform: `translate(${tx}px, ${ty}px)` }}
        >
          <div className="nj-slip-head">
            <h4 className="nj-slip-title">{title}</h4>
            <span className="nj-slip-pager">第 {pageNumber} / {totalPages} 页</span>
          </div>

          {voidNotice ? (
            <div className="nj-slip-void">{voidNotice}</div>
          ) : null}

          <div className="nj-slip-meta">
            {meta.map(item => (
              <div key={item.label} className="nj-slip-meta-item" title={item.value}>
                <strong>{item.label}：</strong>
                <span>{item.value || '—'}</span>
              </div>
            ))}
          </div>

          <table className="nj-slip-table">
            <colgroup>
              <col className="nj-slip-c-seq" />
              <col className="nj-slip-c-name" />
              <col className="nj-slip-c-code" />
              <col className="nj-slip-c-spec" />
              {headerSizes.map((s, i) => <col key={i} className="nj-slip-c-size" />)}
              <col className="nj-slip-c-qty" />
            </colgroup>
            <thead>
              <tr>
                <th>序</th>
                <th>存货名称</th>
                <th>款号</th>
                <th>颜色/版型</th>
                {headerSizes.map((s, i) => (
                  <th key={i} className="nj-slip-size-th">{s.includes('\n') ? s : s.replace('/', '/\n')}</th>
                ))}
                <th>数量</th>
              </tr>
            </thead>
            <tbody>
              {sections.length === 0 ? (
                <tr>
                  <td colSpan={5 + slotCount} className="nj-slip-empty">没有已记录明细</td>
                </tr>
              ) : (
                sections.map((sec, secIdx) => {
                  const remaining = Math.max(0, rowsPerPage - renderedRows);
                  const slice = sec.rows.slice(0, remaining);
                  if (!slice.length) return null;
                  return (
                    <React.Fragment key={sec.sizeGroupId}>
                      {secIdx > 0 ? (
                        <tr className="nj-slip-group-row">
                          <td colSpan={4} className="is-left">尺码组切换：{sec.sizeGroupName}</td>
                          {headerSizes.map((_, i) => {
                            const lbl = sec.sizes[i] ?? '';
                            return <td key={i} className="nj-slip-size-th">{lbl.includes('\n') ? lbl : lbl.replace('/', '/\n')}</td>;
                          })}
                          <td>小计</td>
                        </tr>
                      ) : null}
                      {slice.map(r => {
                        seq += 1;
                        renderedRows += 1;
                        return (
                          <tr key={r.key}>
                            <td>{r.seq ?? seq}</td>
                            <td className="is-left" title={r.productName}>{r.productName}</td>
                            <td title={r.productCode}>{r.productCode}</td>
                            <td title={r.spec}>{r.spec}</td>
                            {headerSizes.map((_, i) => (
                              <td key={i}>{r.quantities[i] ? r.quantities[i] : ''}</td>
                            ))}
                            <td className="is-bold">{r.rowTotal}</td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  );
                })
              )}
              <tr className="nj-slip-total-row">
                <td colSpan={4 + slotCount} className="is-right">{totalPages > 1 ? '本页小计' : '合计'}</td>
                <td className="is-bold">{pageTotalQuantity ?? totalQuantity}</td>
              </tr>
            </tbody>
          </table>

          {showDocumentFooter ? (
            <div className="nj-slip-foot">
              <span>{summaryText ? <><strong>商品汇总：</strong>{summaryText}</> : null}</span>
              <span><strong>整单调拨总数：</strong>{totalQuantity} 件</span>
            </div>
          ) : null}
        </div>
      </article>
    </div>
  );
}
