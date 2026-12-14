import { useEffect, useRef, useState } from 'react';
import { Radio } from '@arco-design/web-react';
import { createOriginalWorkbook } from '../../../app/runtime/common/original-workbook.ts';
import type { InventoryDisplaySettings, InventoryFilter, InventoryOutputReader } from '../../../inventory/contracts.ts';
import { createInventoryPrintHtmlStream, inventoryWorkbookRowsStream } from '../../../inventory/output-adapter.ts';
import { assertInventoryDownloadSize, InventoryOutputTooLargeError } from '../../../inventory/output-budget.ts';
import { yintaiInventoryWorkbookRows } from '../../../inventory/yintai-workbook.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { ProductFullPageReadOnlyReader } from '../../../products/product-page-contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiModal } from '../../ui/index.ts';

export interface InventoryOutputModalsV2Props {
  readonly kind: 'export' | 'print';
  readonly scope: ReadScope;
  readonly reader: InventoryOutputReader;
  readonly yintaiReader?: ProductFullPageReadOnlyReader;
  readonly filter: InventoryFilter;
  readonly settings: InventoryDisplaySettings;
  readonly onAccessFailure: (error: HttpQueryError) => void;
  readonly onClose: () => void;
}

export function InventoryOutputModalsV2(p: InventoryOutputModalsV2Props) {
  const [template, setTemplate] = useState<'default' | 'yintai'>('default');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [html, setHtml] = useState('');
  const [ready, setReady] = useState(false);

  const frameRef = useRef<HTMLIFrameElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);

  const run = async (selectedTemplate: 'default' | 'yintai' = 'default') => {
    if (requestRef.current || !p.scope.active) return;
    const own = new AbortController();
    const id = ++generationRef.current;
    requestRef.current = own;
    const signal = AbortSignal.any([own.signal, p.scope.signal]);
    const isCurrent = () => !signal.aborted && generationRef.current === id;

    setBusy(true);
    setError('');
    setHtml('');
    setReady(false);

    try {
      const read = {
        parameters: p.filter,
        signal,
        identity: p.scope.identity,
        routeInstanceId: p.scope.routeInstanceId,
        entityId: null,
      };
      if (p.kind === 'print') {
        const doc = await createInventoryPrintHtmlStream(p.reader, read, p.settings);
        if (isCurrent()) setHtml(doc);
      } else {
        const useYintai = selectedTemplate === 'yintai' && Boolean(p.yintaiReader);
        const source =
          useYintai && p.yintaiReader
            ? yintaiInventoryWorkbookRows(p.reader, read, p.yintaiReader)
            : inventoryWorkbookRowsStream(p.reader, read, p.settings);
        let exhausted = false;
        const rows = (async function* () {
          for await (const row of source) yield row;
          exhausted = true;
        })();
        let bytes: Uint8Array<ArrayBuffer>;
        try {
          bytes = await createOriginalWorkbook(rows, useYintai ? '银泰库存' : '库存状况', signal);
          if (!exhausted) throw new HttpQueryError('malformed-response', 'INVENTORY_OUTPUT_NOT_CONSUMED');
        } finally {
          await rows.return(undefined);
          await source.return(undefined);
        }
        if (!isCurrent()) return;
        assertInventoryDownloadSize(bytes.byteLength);
        const url = URL.createObjectURL(
          new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        );
        const link = document.createElement('a');
        link.href = url;
        link.download = useYintai ? '银泰库存.xlsx' : '库存状况.xlsx';
        document.body.append(link);
        try {
          link.click();
        } finally {
          link.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
        p.onClose();
      }
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof HttpQueryError && ['forbidden', 'unauthenticated'].includes(err.kind)) {
        p.onAccessFailure(err);
        p.scope.dispose();
        return;
      }
      if (err instanceof InventoryOutputTooLargeError) {
        own.abort(err);
        setBusy(false);
        setError(err.message);
      } else {
        setError(p.kind === 'export' ? '导出失败了，请再试一次。' : '预览没打开，请再试一次。');
      }
    } finally {
      if (requestRef.current === own) requestRef.current = null;
      if (isCurrent()) setBusy(false);
    }
  };

  useEffect(() => {
    let mounted = true;
    if (p.kind === 'print') {
      queueMicrotask(() => {
        if (mounted) void run('default');
      });
    }
    return () => {
      mounted = false;
      generationRef.current++;
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, []);

  if (p.kind === 'export') {
    return (
      <UiModal
        visible
        title="导出库存"
        width={460}
        onCancel={p.onClose}
        footer={
          <>
            <UiButton onClick={p.onClose}>取消</UiButton>
            <UiButton type="primary" loading={busy} onClick={() => void run(template)}>
              {busy ? '导出中…' : error ? '重新导出' : '导出'}
            </UiButton>
          </>
        }
      >
        <Radio.Group
          name="inv-v2-export-template"
          className="inv-v2-export-options"
          value={template}
          disabled={busy}
          onChange={val => setTemplate(val as 'default' | 'yintai')}
          aria-label="选择导出模板"
        >
          <Radio value="default" disabled={busy} className="inv-v2-export-radio">
            {({ checked }) => (
              <div className={`inv-v2-export-card${checked ? ' is-checked' : ''}${busy ? ' is-disabled' : ''}`}>
                <span className={`inv-v2-export-dot${checked ? ' is-checked' : ''}`} aria-hidden="true" />
                <span>
                  <strong>默认库存明细</strong>
                  <small>按仓库分别展示，尺码横向排列。</small>
                </span>
              </div>
            )}
          </Radio>
          <Radio value="yintai" disabled={busy || !p.yintaiReader} className="inv-v2-export-radio">
            {({ checked }) => (
              <div
                className={`inv-v2-export-card${checked ? ' is-checked' : ''}${busy || !p.yintaiReader ? ' is-disabled' : ''}`}
                title={p.yintaiReader ? undefined : '当前入口未接入商品资料。'}
              >
                <span className={`inv-v2-export-dot${checked ? ' is-checked' : ''}`} aria-hidden="true" />
                <span>
                  <strong>银泰库存模板</strong>
                  <small>按颜色、尺码合并所选仓库，保留各版型条码。</small>
                </span>
              </div>
            )}
          </Radio>
        </Radio.Group>
        <p className="inv-v2-export-note">这次查到的明细都会导出，不含小计和合计。</p>
        {error ? (
          <div style={{ marginTop: 10 }}>
            <UiAlertBar tone="danger" label="导出失败">
              {error}
            </UiAlertBar>
          </div>
        ) : null}
      </UiModal>
    );
  }

  return (
    <UiModal
      visible
      title="库存打印预览"
      width="min(calc(100vw - 48px), 1160px)"
      className="inv-v2-print-modal"
      onCancel={p.onClose}
      footer={
        <>
          <UiButton onClick={p.onClose}>关闭</UiButton>
          {error ? <UiButton onClick={() => void run('default')}>再试一次</UiButton> : null}
          <UiButton
            type="primary"
            disabled={!ready}
            onClick={() => {
              frameRef.current?.contentWindow?.focus();
              frameRef.current?.contentWindow?.print();
            }}
          >
            打印
          </UiButton>
        </>
      }
    >
      <p className="inv-v2-print-note">这里会显示这次查到的全部结果，点击右下角「打印」即可调用系统打印。</p>
      {error ? (
        <UiAlertBar tone="danger" label="预览失败">
          {error}
        </UiAlertBar>
      ) : busy && !html ? (
        <div className="inv-v2-print-loading" role="status">
          <span className="nj-skel-bar" style={{ width: 220, height: 14 }} />
          <span>正在准备全量打印预览…</span>
        </div>
      ) : (
        <iframe
          ref={frameRef}
          className="inv-v2-print-frame"
          title="库存分区全量打印预览"
          srcDoc={html || undefined}
          onLoad={() => setReady(Boolean(html))}
        />
      )}
    </UiModal>
  );
}
