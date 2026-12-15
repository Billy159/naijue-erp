import { useEffect, useRef, useState } from 'react';
import { createOriginalWorkbook } from '../../../app/runtime/common/original-workbook.ts';
import type { InventoryDisplaySettings, InventoryFilter, InventoryOutputReader } from '../../../inventory/contracts.ts';
import { createInventoryPrintHtmlStream, inventoryWorkbookRowsStream } from '../../../inventory/output-adapter.ts';
import { assertInventoryDownloadSize, InventoryOutputTooLargeError } from '../../../inventory/output-budget.ts';
import { yintaiInventoryWorkbookRows } from '../../../inventory/yintai-workbook.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { ProductFullPageReadOnlyReader } from '../../../products/product-page-contracts.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { UiAlertBar, UiButton, UiModal } from '../../ui/index.ts';

export type InventoryExportTemplate = 'default' | 'yintai';

export async function downloadInventoryWorkbook(p: {
  readonly template: InventoryExportTemplate;
  readonly scope: ReadScope;
  readonly reader: InventoryOutputReader;
  readonly yintaiReader?: ProductFullPageReadOnlyReader;
  readonly filter: InventoryFilter;
  readonly settings: InventoryDisplaySettings;
  readonly signal: AbortSignal;
}): Promise<void> {
  const read = {
    parameters: p.filter,
    signal: p.signal,
    identity: p.scope.identity,
    routeInstanceId: p.scope.routeInstanceId,
    entityId: null,
  };
  const useYintai = p.template === 'yintai' && Boolean(p.yintaiReader);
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
    bytes = await createOriginalWorkbook(rows, useYintai ? '银泰库存' : '库存状况', p.signal);
    if (!exhausted) throw new HttpQueryError('malformed-response', 'INVENTORY_OUTPUT_NOT_CONSUMED');
  } finally {
    await rows.return(undefined);
    await source.return(undefined);
  }
  if (p.signal.aborted) return;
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
}

export interface InventoryOutputModalsV2Props {
  readonly scope: ReadScope;
  readonly reader: InventoryOutputReader;
  readonly filter: InventoryFilter;
  readonly settings: InventoryDisplaySettings;
  readonly onAccessFailure: (error: HttpQueryError) => void;
  readonly onClose: () => void;
}

export function InventoryOutputModalsV2(p: InventoryOutputModalsV2Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [html, setHtml] = useState('');
  const [ready, setReady] = useState(false);

  const frameRef = useRef<HTMLIFrameElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);

  const run = async () => {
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
      const doc = await createInventoryPrintHtmlStream(p.reader, read, p.settings);
      if (isCurrent()) setHtml(doc);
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
        setError('预览没打开，请再试一次。');
      }
    } finally {
      if (requestRef.current === own) requestRef.current = null;
      if (isCurrent()) setBusy(false);
    }
  };

  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) void run();
    });
    return () => {
      mounted = false;
      generationRef.current++;
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, []);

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
          {error ? <UiButton onClick={() => void run()}>再试一次</UiButton> : null}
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
