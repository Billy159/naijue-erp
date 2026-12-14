import React, {useState, useLayoutEffect} from 'react';
import {Alert} from '@arco-design/web-react';
import {UiButton, UiCheckbox, UiModal} from './controls.tsx';
import {UiBatchBar, type UiDataColumn} from './list.tsx';

export type BatchMode = 'normal' | 'approve' | 'export';
export interface BatchFailure {number:string;reason:string}
export interface BatchOutcome {total:number; failures:BatchFailure[]; error?:string}
export interface BatchOptions<Row> {
  mode:BatchMode;
  onModeChange:(mode:BatchMode)=>void;
  pageRows:Row[];
  resetKey?:unknown;
  resultSet?:readonly Row[];
  rowKey:(row:Row)=>string;
  rowLabel:(row:Row)=>string;
  allowed:(row:Row, mode:BatchMode)=>boolean;
  onApprove:(rows:Row[])=>Promise<BatchFailure[]>;
  exportLimit:number;
  initialSelectPage?:boolean;
  initialOutcome?:BatchOutcome;
  previewLoading?:'approve'|'export';
  container?:React.RefObject<HTMLDivElement|null>;
}

export function useBatchActions<Row>(props:BatchOptions<Row>){
  const {mode,onModeChange,pageRows,rowKey,exportLimit,container}=props;
  const [selected,setSelected]=useState(()=>new Set<string>());
  const [dialog,setDialog]=useState<Row[]|null>(null);
  const batch = mode !== 'normal';
  const approving = mode === 'approve';
  const eligible = (row: Row) => props.allowed(row, mode);
  const available = pageRows.filter(eligible);
  const selectedRows = available.filter(row => selected.has(rowKey(row)));
  const count = selectedRows.length;
  const limit = mode === 'export' ? exportLimit : available.length;
  const allChecked = count > 0 && count === Math.min(limit, available.length);
  const [notice, setNotice] = useState<'' | 'limit' | 'manual'>('');
  function selectPage(checked: boolean) {
    const next = checked ? available.slice(0, limit) : [];
    setSelected(previous => !checked && !previous.size ? previous : new Set(next.map(rowKey)));
    setNotice(checked && available.length > limit ? 'limit' : '');
  }

  const selectionKey=JSON.stringify(available.map(rowKey));
  function clear(){selectPage(false);}
  useLayoutEffect(clear,[selectionKey,mode,props.resultSet,props.resetKey]);
  useLayoutEffect(()=>{if(props.initialSelectPage)selectPage(true);},[]);
  function toggleRow(row: Row) {
    if (!eligible(row)) return;
    if (mode === 'export' && !selected.has(rowKey(row)) && count >= exportLimit) {
      setNotice('manual');
      return;
    }
    setNotice('');
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(rowKey(row))) next.delete(rowKey(row));
      else next.add(rowKey(row));
      return next;
    });
  }

  const selectionColumn:UiDataColumn<Row> = {
    key: 'selection', headerClassName: 'nj-check-cell', className: 'nj-check-cell',
    header: (
      <UiCheckbox
        aria-label="全选当前页可选单据"
        disabled={!available.length}
        checked={allChecked}
        indeterminate={count > 0 && !allChecked}
        onChange={selectPage}
      />
    ),
    render: row => (
      <UiCheckbox
        aria-label={`选择 ${props.rowLabel(row)}`}
        disabled={!eligible(row)}
        checked={eligible(row) && selected.has(rowKey(row))}
        onChange={() => toggleRow(row)}
      />
    ),
  };

  const [processingCount, setPending] = useState(0);
  const pending = props.previewLoading === 'approve' ? count : processingCount;
  const [dismissed, dismiss] = useState(false);
  const previewExport = !dismissed && props.previewLoading === 'export' && count > 0;
  useLayoutEffect(() => {
    const root = container?.current?.closest('.nj-list-page');
    const targets = root?.querySelectorAll<HTMLElement>('.nj-table-surface,.nj-pagination-footer');
    targets?.forEach(el => { el.inert = !!pending; });
  }, [pending]);
  const [outcome, setOutcome] = useState<BatchOutcome|null>(props.initialOutcome ?? null);
  const failed = outcome?.failures.length ?? 0;
  React.useEffect(() => {
    if (outcome === props.initialOutcome || !outcome || failed || outcome.error) return;
    const timer = window.setTimeout(() => setOutcome(null), 4000);
    return () => window.clearTimeout(timer);
  }, [outcome, failed, props.initialOutcome]);
  async function approve() {
    if (pending || !count) return;
    setPending(count);
    try {
      const failures = await props.onApprove(structuredClone(selectedRows));
      setOutcome({ total: count, failures });
    } catch {
      setOutcome({ total: count, failures: [], error: '未能确认审核结果，请刷新核对单据状态。' });
    } finally {
      setPending(0);
      setSelected(new Set());
      onModeChange('normal');
    }
  }
  function begin(next: BatchMode) { setOutcome(null); onModeChange(next); }

  function finishExport(){setDialog(null);clear();onModeChange('normal');}
  function cancelExport(){dismiss(true);setDialog(null);}
  return {
    mode,batch,approving,pending,count,notice,available,selectedRows,limit,selectionColumn,
    tone:mode==='export'?'success' as const:'primary' as const,
    eligible,isSelected:(row:Row)=>eligible(row)&&selected.has(rowKey(row)),toggleRow,
    clear,begin,exit:()=>onModeChange('normal'),outcome,closeOutcome:()=>setOutcome(null),
    submit:()=>approving?approve():setDialog(structuredClone(selectedRows)),
    exportRows:dialog??(previewExport?selectedRows:null),previewExport,cancelExport,finishExport,
  };
}

export interface UiBatchActionsProps {
  mode:BatchMode; count:number; pending:number; unavailable?:boolean;
  begin:(mode:BatchMode)=>void; exit:()=>void; submit:()=>void;
  exportLabel:string; confirmExportLabel:string; children?:React.ReactNode;
}
export function UiBatchActions({mode,count,pending,unavailable,begin,exit,submit,exportLabel,confirmExportLabel,children}:UiBatchActionsProps){
  const approving=mode==='approve';
  return mode === 'normal' ? (
    <>
      <UiButton disabled={unavailable} onClick={() => begin('export')}>{exportLabel}</UiButton>
      <UiButton disabled={unavailable} onClick={() => begin('approve')} aria-label="批量审核">批量审核</UiButton>
      {children}
    </>
  ) : (
    <>
      <UiButton disabled={!!pending || unavailable} onClick={exit}>取消</UiButton>
      <UiButton
        type="primary"
        className={approving ? undefined : 'nj-export-button'}
        aria-busy={!!pending} loading={!!pending} disabled={!!pending || !count || unavailable}
        onClick={submit}
      >
        {pending ? '正在审核' : approving ? '确认批量审核' : confirmExportLabel}{count > 0 && ` (${count})`}
      </UiButton>
    </>
  );

}

export interface UiBatchFeedbackProps {
  mode:BatchMode; pending:number; count:number; limit:number; availableCount:number;
  notice:''|'limit'|'manual'; outcome:BatchOutcome|null;
  closeOutcome:()=>void; clear:()=>void; exit:()=>void;
  documentName:string; exportLabel:string; summary:React.ReactNode;
}
export function UiBatchFeedback({mode,pending,count,limit,availableCount,notice,outcome,closeOutcome,clear,exit,documentName,exportLabel,summary}:UiBatchFeedbackProps){
  const failed=outcome?.failures.length??0;
  const approving=mode==='approve', batch=mode!=='normal', tone=approving?'primary':'success';
  return pending ? <UiBatchBar label="批量审核中">正在审核 {pending} 张{documentName}，请稍候…</UiBatchBar>
        : outcome ? <>
          <UiBatchBar tone={failed || outcome.error ? 'primary' : 'success'}
            className={failed || outcome.error ? 'nj-warning' : ''}
            label={outcome.error ? '结果待核实' : failed ? (failed === outcome.total ? '审核失败' : '部分失败') : '审核成功'}
            actions={<>
              <UiButton type="text" onClick={closeOutcome}>关闭</UiButton>
            </>}>
            {outcome.error || <>成功 {outcome.total - failed} 张{failed > 0 && <>，失败 {failed} 张
              <span className="nj-reasons">{outcome.failures.map(item =>
                <span key={item.number}><strong>{item.number}</strong>{item.reason}</span>)}</span>
            </>}</>}
          </UiBatchBar>
        </> : batch && (
          <UiBatchBar
            tone={tone}
            label={approving ? '批量审核中' : exportLabel}
            actions={<>
              <UiButton type="text" onClick={clear}>清空选择</UiButton>
              <UiButton type="text" onClick={exit}>退出批量</UiButton>
            </>}
          >
            <span>{notice === 'limit' ? "已选本页前" : "已勾选"} <strong>{count}</strong> 张
            {approving ? `未审核${documentName}（当前页共 ${availableCount} 张可审）` : <>{documentName}（{summary}）</>}</span>
            {notice && mode === 'export' && <span className="nj-limit" role="alert">
              {notice === 'limit' ? `单次上限 ${limit} 张，剩余 ${availableCount - limit} 张请另行导出。` : `单次最多导出 ${limit} 张，请先取消一张再勾选。`}
            </span>}
          </UiBatchBar>
        );
}

export interface UiBatchExportDialogProps {
  title:string; previewBusy?:boolean; onCancel:()=>void; onDone:()=>void;
  onSubmit:(signal:AbortSignal)=>void|Promise<void>; children:React.ReactNode;
  submitLabel?:string; busyLabel?:string;
}
export function UiBatchExportDialog({title,previewBusy,onCancel,onSubmit,onDone,children,submitLabel='确认导出 .xlsx',busyLabel='正在生成 Excel…'}:UiBatchExportDialogProps){
  const [busy, setBusy] = useState(!!previewBusy);
  const [error, setError] = useState('');

  const [controller] = useState(() => new AbortController());
  function close() {
    controller.abort();
    onCancel();
  }
  async function submit() {
    if (busy || controller.signal.aborted) return;
    setBusy(true);
    setError('');
    try {
      await onSubmit(controller.signal);
      if (controller.signal.aborted) return;
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试');
      setBusy(false);
    }
  }

  return (
    <UiModal
      visible
      title={title}
      style={{ width: 1060, maxWidth: 'calc(100vw - 2 * var(--nj-page-inset))' }}
      closable
      maskClosable={!busy}
      escToExit
      onCancel={close}
      footer={<>
        <UiButton onClick={close}>取消</UiButton>
        <UiButton type="primary" className="nj-export-button" aria-busy={busy} loading={busy} onClick={submit}>
          {busy ? busyLabel : submitLabel}
        </UiButton>
      </>}
    >
      {error && <Alert type="error" content={error} />}
      {children}
    </UiModal>
  );
}
