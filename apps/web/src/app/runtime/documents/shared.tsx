import Select, { type SelectProps } from '@arco-design/web-react/es/Select';
import DatePicker from '@arco-design/web-react/es/DatePicker';
import Trigger from '@arco-design/web-react/es/Trigger';
import { businessDate, entityId } from '../../../../../../packages/domain/src/index.ts';
import type { ReplicaSalesSession } from './sales-pages.tsx';
import type { ReplicaTransferSession } from './transfer-pages.tsx';
import { salesMoney, createSalesHttpReader, type SalesDetailDto, type SalesListQuery, type SalesReference, type SalesReferenceKind, type SalesReferenceReader } from '../../../sales/index.ts';
import { transferDetailResponse, createTransferHttpReader, type TransferDetailDto, type TransferListQuery } from '../../../transfers/index.ts';
import { useEffect, useState, useSyncExternalStore, useLayoutEffect, useRef, useMemo, isValidElement, cloneElement, type ReactNode, type ComponentType } from 'react';
import { LatestQuery, type QueryRead, type ReadScope } from '../../../loading/index.ts';
import { HttpQueryError, createHttpJsonQuery, type DocumentHistoryEntry, type HttpQueryOptions } from '../../../transport/index.ts';
import { closeNativeModal, restoreModalTrigger, showNativeModal, uncertainOperation, SaleDialog, CandidateScrollStatus, candidateQuery, useCandidateScroll, scrollCandidateEnd, SourceControl, singleCss, FilterMultiSelect } from '../common/ui.tsx';
export { SaleDialog };
import { SALES_QUERY_MAX_FILTER_IDS, parseSalesListQuery, parseOrdinarySalesTotalsQuery, type SalesUnifiedListPage, type SalesUnifiedSummary, type DocumentListIdentity, type OrdinaryDocumentPage, type OrdinarySalesSummary, type OrdinaryDocumentTotals, type OrdinarySalesTotals, type OrdinarySalesTotalsQuery } from '../../../../../../packages/application/src/sales-query-service.ts';
import { parseTransferListQuery, parseOrdinaryTransferTotalsQuery, type TransferUnifiedListPage, type TransferUnifiedSummary, type OrdinaryTransferSummary, type OrdinaryTransferTotals, type OrdinaryTransferTotalsQuery } from '../../../../../../packages/application/src/transfer-query-service.ts';
import type { DocumentResponsibleStaffCapability, DocumentResponsibleStaffPage } from '../../../application/contracts.ts';
import type { ReplicaSession } from '../common/core.ts';
import { createStaffSettingsHttpReader } from '../../../staff-settings/index.ts';
import { createCurrentFormHttpReader, documentSpecOptions } from '../../../current-form/shared.ts';
import { dateCss, filterCss } from '../inventory/views.tsx';
import { createPortal } from 'react-dom';
import type { SalesProposalSession, SalesProposalSnapshot, SalesProposalEntry } from '../../../current-form/sales-proposal.ts';
import type { CurrentFormProduct, CurrentFormSku, CurrentSalesReferenceItem } from '../../../../../../packages/application/src/current-form-ports.ts';
import { SelectionBudgetError, type ProductReadOnlyReader, type InventoryLedgerEntry } from '../../../inventory/index.ts';
import { ProductCandidatePreview } from '../products/shared.tsx';

export const loadDocumentOutputActions = () => import('../../../components/document-output.tsx').then(m => ({ default: m.DocumentOutputActions }));
export function DocumentWriteRecovery(p: { readonly variant?: 'transfer'; readonly phase: string; readonly requestKey: string | null; readonly notice: string | null; readonly checkReceipt: () => Promise<boolean>; readonly replayOriginal: () => Promise<boolean>; readonly cancelWaiting: () => void; readonly onCommitted: () => void }) {
  const [open, setOpen] = useState(true), autoChecked = useRef<string | null>(null);
  const finish = async (task: Promise<boolean>) => { await task; p.onCommitted(); };
  useEffect(() => {
    if (p.phase !== 'uncertain' || !p.requestKey) { if (p.phase === 'idle' || p.phase === 'committed') autoChecked.current = null; return; }
    setOpen(true);
    if (autoChecked.current !== p.requestKey) { autoChecked.current = p.requestKey; void finish(p.checkReceipt()); }
  }, [p.phase, p.requestKey]);
  return <>
    {['submitting', 'checking', 'replaying'].includes(p.phase) && <div role="status">正在处理保存请求，请稍候… <button type="button" className="btn" onClick={p.cancelWaiting}>取消等待</button></div>}
    {p.phase === 'uncertain' && (open
      ? <SaleDialog {...(p.variant ? { variant: p.variant } : {})} title={uncertainOperation.title} close={() => setOpen(false)} footer={<><button type="button" className="btn" onClick={() => void finish(p.checkReceipt())}>{uncertainOperation.check}</button><button type="button" className="btn primary" onClick={() => void finish(p.replayOriginal())}>{uncertainOperation.retry}</button></>}><p>{p.notice ?? uncertainOperation.body}</p></SaleDialog>
      : <button type="button" className="btn" onClick={() => setOpen(true)}>查看保存进度</button>)}
  </>;
}
export function useDocumentListState<F, Q extends { readonly page: number; readonly pageSize: number }, D extends { readonly page: number; readonly exactTotal: string }>(o: {
  readonly query: LatestQuery<Q, D>;
  readonly view: { draft: F; applied: F; size: number; requested?: { sequence: number; draft: F }; more: boolean; scrollTop: number; scrollLeft: number; reload: boolean };
  readonly needsListRefresh: boolean;
  readonly emptyFilter: () => F;
  readonly toParams: (filter: F, size: number) => Q;
  readonly getDateError: (filter: F) => string | null;
  readonly denied: (e: HttpQueryError) => void;
}) {
  const state = useSyncExternalStore(o.query.subscribe, o.query.getSnapshot, o.query.getSnapshot), success = state.success, data = success?.data, busy = state.phase === 'loading';
  const [draft, setDraft] = useState(o.view.draft), [applied, setApplied] = useState(o.view.applied), [more, setMore] = useState(o.view.more), [error, setError] = useState(''), [resetEpoch, setResetEpoch] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => { o.view.draft = draft; o.view.more = more; }, [draft, more]);
  const execute = (parameters: Q, chosen: F) => { const snapshot = structuredClone(chosen); void o.query.run(parameters); const req = o.query.getSnapshot().request; if (req) o.view.requested = { sequence: req.sequence, draft: snapshot }; };
  useEffect(() => { if (success) { o.view.size = success.parameters.pageSize; if (o.view.requested?.sequence === success.sequence) { o.view.applied = o.view.requested.draft; setApplied(o.view.requested.draft); } } }, [success]);
  useEffect(() => { if (state.phase === 'idle' || o.view.reload || o.needsListRefresh) { o.view.reload = false; execute(o.toParams(o.view.applied, o.view.size), o.view.applied); } return () => o.query.cancel(); }, [o.query]);
  useEffect(() => { if (state.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(state.error.kind)) o.denied(state.error); }, [state.error]);
  useLayoutEffect(() => { if (scrollRef.current) { scrollRef.current.scrollTop = o.view.scrollTop; scrollRef.current.scrollLeft = o.view.scrollLeft; } }, []);
  const set = <K extends keyof F>(key: K, value: F[K]) => setDraft(old => ({ ...old, [key]: value }));
  const size = success?.parameters.pageSize ?? o.view.size, page = data?.page ?? 1;
  const run = (reset = false) => { try { const next = reset ? o.emptyFilter() : draft, params = o.toParams(next, size); if (reset) { setDraft(next); setResetEpoch(v => v + 1); } setError(''); o.view.scrollTop = 0; o.view.scrollLeft = 0; execute(params, next); } catch { setError(o.getDateError(draft) ?? '请检查查询条件和日期。'); } };
  const retry = () => { if (state.request) { setError(''); execute(state.request.parameters, o.view.requested?.sequence === state.request.sequence ? o.view.requested.draft : o.view.applied); } };
  return { state, success, data, busy, draft, applied, more, setMore, error, resetEpoch, scrollRef, set, size, page, changed: JSON.stringify(draft) !== JSON.stringify(applied), execute, run, retry };
}
export function documentDateOrderMessage(start:string,end:string):string|null {
 if(!start||!end)return null;
 try{businessDate(start);businessDate(end);}catch{return null;}
 return start>end?'开始日期不能晚于结束日期。':null;
}
type Action = 'APPROVE' | 'UNAPPROVE' | 'VOID';
export type DisplayedActionOutcome = 'committed' | 'changed' | 'failed';
interface DocId { readonly id: string; readonly version: number; readonly status: string }
async function submitDisplayed(ordinary: boolean, active: boolean, basis: string, expected: DocId, open: (id: string) => Promise<boolean>, header: () => DocId | undefined, discard: () => void, submit: (a: Action) => Promise<unknown>, committed: () => boolean, action: Action): Promise<DisplayedActionOutcome> {
  if ((!ordinary && basis !== 'RUNTIME_LEDGER') || !active || !(await open(expected.id))) return 'failed';
  const cur = header();
  if (!cur || cur.id !== expected.id || cur.version !== expected.version || cur.status !== expected.status) { discard(); return 'changed'; }
  await submit(action); return committed() ? 'committed' : 'failed';
}
export const submitDisplayedSalesAction = (s: ReplicaSalesSession, shown: SalesDetailDto, action: Action) =>
  submitDisplayed(s.ordinary, s.scope.active, shown.stockBasis, shown.document.header, id => s.editor.openExisting(id), () => s.editor.getSnapshot().command.editor?.detail?.document.header, () => s.editor.discardEditor(), a => s.editor.submit(a), () => s.editor.getSnapshot().command.write.phase === 'committed', action);
export const submitDisplayedTransferAction = (s: ReplicaTransferSession, shown: TransferDetailDto, action: Action) =>
  submitDisplayed(s.ordinary, s.scope.active, shown.stockBasis, shown.document.header, id => s.workspace.openExisting(id), () => s.workspace.getSnapshot().editor?.detail?.document.header, () => s.workspace.discardEditor(), a => s.workspace.submit(a), () => s.workspace.getSnapshot().write.phase === 'committed', action);
export function DocumentDetailBack({ onBack, disabled }: { onBack: () => void; disabled?: boolean }) {
  return <button type="button" className="btn tc-detail-back" aria-label="返回列表" title="返回列表" onClick={onBack} disabled={disabled}><span aria-hidden>‹</span></button>;
}
export function DocumentDetailFooter({ id, className, children, pagination }: {
  id?: string;
  className?: string;
  children: ReactNode;
  pagination?: ReactNode;
}) {
  return <footer id={id} className={['tc-foot', 'tc-detail-footer', className].filter(Boolean).join(' ')}>
    <div className="tc-detail-footer-main">{children}</div>
    {pagination}
  </footer>;
}

export function DocumentDetailSummary({ styles, quantity, children, className }: {
  styles: ReactNode;
  quantity: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return <div className={['tc-detail-summary', className].filter(Boolean).join(' ')}>
    <strong>{styles}款</strong><strong>{quantity}件</strong>{children}
  </div>;
}
const ACTION_LABELS = { SAVE: '保存', APPROVE: '审核', UNAPPROVE: '弃审', VOID: '作废' } as const;
export interface DocumentHistoryPage { readonly page: number; readonly exactTotal: string; readonly items: readonly DocumentHistoryEntry[] }

export function DocumentHistoryDialog(p: { readonly scope: ReadScope; readonly title: string; readonly variant?: 'transfer'; readonly intro?: string; readonly readPage: (read: QueryRead<number>) => Promise<DocumentHistoryPage>; readonly close: () => void; readonly denied: (e: HttpQueryError) => void }) {
  const [query] = useState(() => new LatestQuery({ scope: p.scope, execute: p.readPage }));
  const state = useSyncExternalStore(query.subscribe, query.getSnapshot, query.getSnapshot), data = state.success?.data, run = (page: number) => void query.run(page);
  useEffect(() => { run(1); return () => query.dispose(); }, [query]);
  useEffect(() => { if (state.error instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(state.error.kind)) p.denied(state.error); }, [state.error]);
  return <SaleDialog {...(p.variant ? { variant: p.variant } : {})} title={p.title} close={p.close} footer={data && <><span>共 {data.exactTotal} 条</span><button className="btn" disabled={state.phase === 'loading' || data.page <= 1} onClick={() => run(data.page - 1)}>上一页</button><span>第 {data.page} 页</span><button className="btn" disabled={state.phase === 'loading' || BigInt(data.page) * 20n >= BigInt(data.exactTotal)} onClick={() => run(data.page + 1)}>下一页</button></>}>
    {p.intro && <p>{p.intro}</p>}
    {state.phase === 'loading' ? <p role="status">正在读取操作历史…</p> : state.error ? <p role="alert">操作历史读取失败 <button className="btn" onClick={() => run(state.request?.parameters ?? 1)}>重试</button></p>
      : data?.items.map(r => <article className="tc-history" key={r.id}><strong>{ACTION_LABELS[r.action]} · 第 {r.newVersion} 版</strong><small>{new Date(r.occurredAt).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' })}</small></article>)}
    {state.phase === 'success' && !data?.items.length && <p>暂无成功业务历史</p>}
  </SaleDialog>;
}
export function formatExactCount(v: string): string {
  if (!/^(?:0|[1-9]\d*|-[1-9]\d*)$/.test(v)) throw new TypeError('Invalid exact count.');
  const neg = v.startsWith('-'), d = neg ? v.slice(1) : v;
  return `${neg ? '-' : ''}${d.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}
export function formatExactMoney(minor: string): string {
  const f = salesMoney(minor), neg = f.startsWith('-'), u = neg ? f.slice(1) : f, dot = u.indexOf('.');
  return `${neg ? '-¥' : '¥'}${u.slice(0, dot).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${u.slice(dot)}`;
}
export type DocumentTotalsState<T> = { readonly phase: 'idle' } | { readonly phase: 'loading' } | { readonly phase: 'ready'; readonly totals: T } | { readonly phase: 'error'; readonly conflict: boolean };

export function useDocumentListTotals<F, T>(o: { readonly scope: ReadScope; readonly busy: boolean; readonly filter: F | null; readonly exactTotal: string | null; readonly readRevision: string | null; readonly listSequence: number | null; readonly zeroTotals: NoInfer<T>; readonly readTotals: (read: QueryRead<{ readonly filter: F; readonly expectedRevision: string }>) => Promise<{ readonly exactTotal: string; readonly totals: T }>; readonly onAccessFailure: (e: HttpQueryError) => void; readonly onConflictRetry: () => void }): { readonly state: DocumentTotalsState<T>; readonly retry: () => void } {
  const { scope, busy, filter, exactTotal, readRevision, listSequence, zeroTotals, readTotals, onAccessFailure, onConflictRetry } = o;
  const cacheKey = filter && exactTotal !== null && readRevision ? JSON.stringify([filter, exactTotal, readRevision.slice(-14)]) : null;
  const [entry, setEntry] = useState<{ readonly key: string; readonly phase: 'loading' | 'ready' | 'error'; readonly totals: T | null; readonly conflict: boolean } | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const isZero = cacheKey !== null && exactTotal === '0', fetchSeq = entry?.key === cacheKey && entry.phase === 'ready' ? null : listSequence;
  useEffect(() => {
    if (!cacheKey || !filter || !readRevision || isZero || !scope.active || entry?.key === cacheKey && entry.phase === 'ready') return;
    const ctrl = new AbortController(), signal = AbortSignal.any([ctrl.signal, scope.signal]); let active = true;
    setEntry({ key: cacheKey, phase: 'loading', totals: null, conflict: false });
    void readTotals({ parameters: { filter, expectedRevision: readRevision }, signal, identity: scope.identity, routeInstanceId: scope.routeInstanceId, entityId: scope.entityId }).then(
      res => { if (active && !signal.aborted) setEntry({ key: cacheKey, phase: 'ready', totals: res.totals, conflict: false }); },
      err => {
        if (!active || signal.aborted) return;
        if (err instanceof HttpQueryError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) { onAccessFailure(err); return; }
        setEntry({ key: cacheKey, phase: 'error', totals: null, conflict: err instanceof HttpQueryError && err.kind === 'conflict' });
      },
    );
    return () => { active = false; ctrl.abort(); };
  }, [cacheKey, fetchSeq, retryToken, isZero, scope]);
  const state: DocumentTotalsState<T> = !cacheKey ? { phase: 'idle' } : isZero ? { phase: 'ready', totals: zeroTotals } : entry?.key === cacheKey && entry.phase === 'ready' && entry.totals !== null ? { phase: 'ready', totals: entry.totals } : entry?.key === cacheKey && entry.phase === 'error' ? { phase: 'error', conflict: entry.conflict } : { phase: 'loading' };
  const retry = () => { if (busy) return; if (state.phase === 'error' && state.conflict) onConflictRetry(); else setRetryToken(n => n + 1); };
  return { state, retry };
}
function renderTotals<T>(state: DocumentTotalsState<T>, retry: () => void, busy: boolean, format: (t: T) => ReactNode): ReactNode {
  if (state.phase === 'idle') return null;
  if (state.phase === 'loading') return '合计计算中…';
  if (state.phase === 'error') return <>合计读取失败，<button type="button" className="tc-totals-retry" disabled={busy} onClick={retry}>重试</button></>;
  return format(state.totals);
}
export const renderSalesTotalsSummary = (state: DocumentTotalsState<OrdinarySalesTotalsPage['totals']>, retry: () => void, busy = false): ReactNode =>
  renderTotals(state, retry, busy, ({ quantity, netDue }) => `合计：数量 ${quantity === null ? '—' : `${formatExactCount(quantity)} 件`}，金额 ${formatExactMoney(netDue)}`);
export const renderTransferTotalsSummary = (state: DocumentTotalsState<OrdinaryTransferTotalsPage['totals']>, retry: () => void, busy = false): ReactNode =>
  renderTotals(state, retry, busy, t => `合计：数量 ${formatExactCount(t.totalQuantity)} 件`);
type Wire<T> = T extends bigint ? string : T extends string | number | boolean | null ? T : T extends readonly (infer V)[] ? readonly Wire<V>[] : T extends object ? { readonly [K in keyof T]: Wire<T[K]> } : T;
export type NormalSalesPage = Wire<SalesUnifiedListPage>;
export type NormalSalesRow = Wire<SalesUnifiedSummary> & { readonly currentPureReturn?: true };
export type NormalTransferPage = Wire<TransferUnifiedListPage>;
export type NormalTransferRow = Wire<TransferUnifiedSummary>;
export type OrdinarySalesPage = Wire<OrdinaryDocumentPage<OrdinarySalesSummary>>;
export type OrdinaryTransferPage = Wire<OrdinaryDocumentPage<OrdinaryTransferSummary>>;
export type OrdinarySalesTotalsPage = Wire<OrdinaryDocumentTotals<OrdinarySalesTotals>>;
export type OrdinaryTransferTotalsPage = Wire<OrdinaryDocumentTotals<OrdinaryTransferTotals>>;

export const documentRowKey = (r: Pick<DocumentListIdentity, 'dataset' | 'batchId' | 'documentId' | 'effectiveVersion'>) => JSON.stringify([r.dataset, r.batchId, r.documentId, r.effectiveVersion]);
function checkOrdinaryPage(v: unknown, p: { page: number; pageSize: number }) {
  const r = v as { profile?: unknown; page?: unknown; pageSize?: unknown; items?: unknown } | null;
  if (!r || r.profile !== 'ORDINARY_DOCUMENT_LIST_V1' || r.page !== p.page || r.pageSize !== p.pageSize || !Array.isArray(r.items)) throw new TypeError('Invalid ordinary document list.');
}
function checkOrdinaryTotals(v: unknown, expectedRevision: string) {
  const r = v as { profile?: unknown; readRevision?: unknown; totals?: unknown } | null;
  if (!r || r.profile !== 'ORDINARY_DOCUMENT_TOTALS_V1' || r.readRevision !== expectedRevision || !r.totals) throw new TypeError('Invalid ordinary document totals.');
}
export function ordinarySalesResponse(v: unknown, p: Readonly<SalesListQuery>): OrdinarySalesPage { checkOrdinaryPage(v, p); return v as OrdinarySalesPage; }
export function ordinaryTransferResponse(v: unknown, p: Readonly<TransferListQuery>): OrdinaryTransferPage { checkOrdinaryPage(v, p); return v as OrdinaryTransferPage; }
export function ordinarySalesTotalsResponse(v: unknown, rev: string): OrdinarySalesTotalsPage { checkOrdinaryTotals(v, rev); return v as OrdinarySalesTotalsPage; }
export function ordinaryTransferTotalsResponse(v: unknown, rev: string): OrdinaryTransferTotalsPage {
  checkOrdinaryTotals(v, rev);
  const t = (v as { totals: Record<string, unknown> }).totals;
  if (typeof t !== 'object' || Object.keys(t).length !== 1 || typeof t.totalQuantity !== 'string' || !/^(?:0|[1-9]\d*)$/.test(t.totalQuantity)) throw new TypeError('Invalid ordinary transfer totals.');
  return v as OrdinaryTransferTotalsPage;
}

export function createOrdinaryListReader(options: HttpQueryOptions) {
  const http = createHttpJsonQuery({ ...options, fetch: (i, init) => { const h = new Headers(init.headers); h.set('x-naijue-document-list', 'ordinary-v1'); h.set('x-naijue-document-summary', 'category-v2'); h.set('x-naijue-sales-return-display', 'pure-return-v1'); h.set('x-naijue-sales-list-categories', 'current-v1'); return options.fetch(i, { ...init, headers: h }); } });
  return Object.freeze({
    readTransferCategories: (read: QueryRead<{ transferId: string }>) => {
      const p = { transferId: entityId('transfer', read.parameters.transferId) };
      return http.post('/transfers/detail/query', p, read.signal, v => { const d = transferDetailResponse(v, p, true); return { documentId: d.document.header.id, effectiveVersion: d.document.header.version, summary: d.categorySummary }; });
    },
    readSales: (read: QueryRead<SalesListQuery>) => { const p = parseSalesListQuery({ ...read.parameters, filter: { ...read.parameters.filter } }); return http.post('/sales/query', p, read.signal, v => ordinarySalesResponse(v, p)); },
    readTransfers: (read: QueryRead<TransferListQuery>) => { const p = parseTransferListQuery({ ...read.parameters, filter: { ...read.parameters.filter } }); return http.post('/transfers/query', p, read.signal, v => ordinaryTransferResponse(v, p)); },
    readSalesTotals: (read: QueryRead<OrdinarySalesTotalsQuery>) => { const p = parseOrdinarySalesTotalsQuery({ ...read.parameters, filter: { ...read.parameters.filter } }); return http.post('/sales/totals/query', p, read.signal, v => ordinarySalesTotalsResponse(v, p.expectedRevision)); },
    readTransferTotals: (read: QueryRead<OrdinaryTransferTotalsQuery>) => { const p = parseOrdinaryTransferTotalsQuery({ ...read.parameters, filter: { ...read.parameters.filter } }); return http.post('/transfers/totals/query', p, read.signal, v => ordinaryTransferTotalsResponse(v, p.expectedRevision)); },
  });
}
export function FinderMatch({text,search}:{text:string;search:string}){
 const query=search.trim(),i=query?text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()):-1;
 return i<0?text:<>{text.slice(0,i)}<mark>{text.slice(i,i+query.length)}</mark>{text.slice(i+query.length)}</>;
}

export function FinderProgress({loaded,total,phase,retry}:{loaded:number;total:bigint;phase:string;retry:()=>void}){
 return <div className="pf-progress"><CandidateScrollStatus hasRows={loaded>0} phase={phase} message="商品读取失败" retry={retry}/>
  {phase==='ready'&&loaded>0&&(BigInt(loaded)<total?<small>已加载 {loaded} / {String(total)} 项 · 下滑继续加载</small>
  :<small>共 {String(total)} 项 · 回车或点击确认</small>)}
 </div>;
}
export function createResponsibleCapability(session:ReplicaSession,parent:ReadScope):DocumentResponsibleStaffCapability{
 const staff=createStaffSettingsHttpReader(session.http),current=createCurrentFormHttpReader(session.http);
 return Object.freeze({allowedRoles:Object.freeze(['ADMIN','WAREHOUSE','SALESPERSON'] as const),async readCandidates(read:Parameters<DocumentResponsibleStaffCapability['readCandidates']>[0]){
  const role=()=>{const auth=session.auth.getSnapshot();if(read.signal.aborted)throw new HttpQueryError('aborted','QUERY_ABORTED');if(auth.phase!=='authenticated'||!auth.principal)throw new HttpQueryError('unauthenticated','UNAUTHENTICATED');if(!parent.active||read.identity.accountId!==parent.identity.accountId||read.identity.sessionRevision!==parent.identity.sessionRevision||read.identity.permissionRevision!==parent.identity.permissionRevision||auth.principal.accountId!==parent.identity.accountId||!['ADMIN','WAREHOUSE','SALESPERSON'].includes(auth.principal.role))throw new HttpQueryError('forbidden','FORBIDDEN');return auth.principal.role;};
  const before=role();let page:DocumentResponsibleStaffPage;
  if(before==='ADMIN'){const result=await staff.readList({...read,parameters:{search:read.parameters.search,page:read.parameters.page,pageSize:20,employmentStatus:'在职',role:'',hallId:null,loginStatus:''}});page={page:result.page,pageSize:20,total:result.total,items:result.items.map(item=>({id:item.id,name:item.name}))};}
  else{const result=await current.readSalesReferences({kind:'salesperson',hallId:null,search:read.parameters.search,page:read.parameters.page,pageSize:20},read.signal),total=Number(result.exactTotal);if(!Number.isSafeInteger(total))throw new TypeError('Employee reference count exceeds the original selector boundary.');page={page:result.page,pageSize:20,total,items:result.items.map(item=>({id:item.id,name:item.name}))};}
  if(role()!==before)throw new HttpQueryError('forbidden','FORBIDDEN');return page;
 }});
}
const EmployeeSelect=Select as unknown as ComponentType<Omit<SelectProps,'value'>&{value:SelectProps['value']|undefined}>;
export function ResponsibleSelect(p:{scope:ReadScope;capability:DocumentResponsibleStaffCapability;selected:{id:string;name:string}|null;disabled:boolean;change:(item:{id:string;name:string})=>void;denied:(error:HttpQueryError)=>void;clear?:()=>void;onIntent?:()=>void}){
 const query=useMemo(()=>candidateQuery(p.scope,read=>p.capability.readCandidates({...read,parameters:{...read.parameters,pageSize:20}})),[p.scope,p.capability]);
 const {state,data,run,next,retry}=useCandidateScroll(query);
 const [visible,setVisible]=useState(false);useEffect(()=>{if(state.error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(state.error.kind))p.denied(state.error);},[state.error]);
 const rows=data?.items??[],options=p.selected&&!rows.some(item=>item.id===p.selected!.id)?[p.selected,...rows]:rows;
 return <SourceControl css={singleCss}>{(portal,host)=><EmployeeSelect className="ui-flat-select" aria-label="负责人" value={p.selected?.id} allowClear={!!p.clear} {...(p.clear?{onClear:()=>{p.onIntent?.();p.clear?.();setVisible(false);query.cancel();}}:{})} placeholder="未指定负责人" disabled={p.disabled} popupVisible={visible} showSearch filterOption={false} loading={state.phase==='loading'} getPopupContainer={()=>portal} triggerProps={{position:'bl',autoAlignPopupWidth:false,popupStyle:{width:Math.min(Math.max(host.getBoundingClientRect().width,300),Math.max(180,innerWidth-host.getBoundingClientRect().left-12))}}} renderFormat={()=><span className="ui-single-tag">{p.selected?.name??''}</span>} onVisibleChange={value=>{if(value)p.onIntent?.();setVisible(value);if(value)run();else query.cancel();}} onSearch={search=>run(search)} onChange={id=>{const selected=rows.find(item=>item.id===id);if(selected){p.onIntent?.();p.change(selected);setVisible(false);query.cancel();}}} onPopupScroll={target=>scrollCandidateEnd(target,next)} dropdownRender={menu=><>{menu}<CandidateScrollStatus hasRows={rows.length>0} phase={state.phase} message="员工资料读取失败" retry={retry}/></>}>{options.map(item=><Select.Option key={item.id} value={item.id} disabled={!rows.some(row=>row.id===item.id)}>{item.name}</Select.Option>)}</EmployeeSelect>}</SourceControl>;
}
const documentDateCss=dateCss.replace('#portal .arco-trigger{','#portal .arco-trigger{left:var(--transfer-popup-left)!important;');
interface SourceDateProps{label:string;value:string;change?:(value:string)=>void;required?:boolean;disabled?:boolean}
export function SourceDate(p:SourceDateProps) {
 return <SourceControl css={documentDateCss}>{(portal,host)=><DocumentDateControl {...p} portal={portal} host={host}/>}</SourceControl>;
}
function DocumentDateControl(p:SourceDateProps&{portal:HTMLElement;host:HTMLElement}){
 const align=()=>p.portal.style.setProperty('--transfer-popup-left',Math.max(8,Math.min(p.host.getBoundingClientRect().left,innerWidth-275))+'px');
 useLayoutEffect(()=>{align();p.host.addEventListener('pointerdown',align,true);p.host.addEventListener('focusin',align);return()=>{p.host.removeEventListener('pointerdown',align,true);p.host.removeEventListener('focusin',align);};},[p.portal,p.host]);
 return <DatePicker value={p.value} format="YYYY-MM-DD" placeholder={p.label} aria-label={p.label} allowClear={!p.required} disabled={p.disabled??false} getPopupContainer={()=>p.portal} onVisibleChange={align} {...(p.change?{onChange:(value:string|string[])=>p.change!(typeof value==='string'?value:'')}:{})}/>;
}
const ClearableSelect=Select as unknown as ComponentType<Omit<SelectProps,'value'>&{value:SelectProps['value']|undefined}>;
export function SourceSingle(p:{label:string;value:string;items:readonly{value:string;label:string}[];change?:(value:string)=>void;disabled?:boolean;clearable?:boolean;placeholder?:string}) {
 return <div className="ui-single-host"><SourceControl css={singleCss}>{portal=><ClearableSelect className="ui-flat-select" aria-label={p.label} value={p.value||undefined} placeholder={p.placeholder??'请选择'+p.label} options={[...p.items]} disabled={p.disabled??false} allowClear={p.clearable??!!p.change} showSearch={false} getPopupContainer={()=>portal} {...(p.change?{onChange:(value:unknown)=>p.change!(typeof value==='string'?value:'')}:{})} renderFormat={()=> <span className="ui-single-tag">{p.items.find(x=>x.value===p.value)?.label??p.value}</span>}/>}</SourceControl></div>;
}
export function SourceMulti(p:{resetKey?:number;label:string;selected:readonly SalesReference[];items:readonly SalesReference[];change:(selected:readonly SalesReference[])=>void;open?:()=>void;close?:()=>void;search?:(value:string)=>void;footer?:ReactNode;next?:()=>void;loading?:boolean;allLabel?:string;searchPlaceholder?:string;countUnit?:string;summaryUnit?:string;totalCount?:number|null;maxSelections?:number;loadAllMatches?:(search:string,signal:AbortSignal,mode:'select'|'deselect')=>Promise<readonly SalesReference[]>;failure?:(error:unknown)=>void}){
 const allLabel=p.allLabel??'全部'+p.label,[text,setText]=useState(''),[committed,setCommitted]=useState(''),[open,setOpen]=useState(false),[error,setError]=useState(''),openRef=useRef(false),searchTimer=useRef<ReturnType<typeof setTimeout>|null>(null),resetEpoch=useRef(p.resetKey);resetEpoch.current=p.resetKey;
 useEffect(()=>{if(searchTimer.current!==null){clearTimeout(searchTimer.current);searchTimer.current=null;}setText('');setCommitted('');setError('');},[p.resetKey]);
 useEffect(()=>()=>{if(searchTimer.current!==null)clearTimeout(searchTimer.current);},[]);
 const trimmed=text.trim(),isRemote=!!p.search,debouncing=isRemote&&open&&trimmed!==committed;
 const displayed=useMemo(()=>debouncing?[]:isRemote||!trimmed?p.items:p.items.filter(item=>item.label.toLocaleLowerCase().includes(trimmed.toLocaleLowerCase())),[debouncing,isRemote,p.items,trimmed]);
 const totalCount=debouncing?null:isRemote?(p.totalCount??null):displayed.length;
 const handleSearch=(value:string)=>{if(resetEpoch.current!==p.resetKey)return;setText(value);setError('');if(!p.search)return;if(searchTimer.current!==null){clearTimeout(searchTimer.current);searchTimer.current=null;}if(!openRef.current)return;const nextTrimmed=value.trim(),epoch=p.resetKey;searchTimer.current=setTimeout(()=>{searchTimer.current=null;if(openRef.current&&resetEpoch.current===epoch){setCommitted(nextTrimmed);p.search?.(nextTrimmed);}},nextTrimmed?180:0);};
 return <SourceControl css={filterCss}>{(portal,host)=><FilterMultiSelect portal={portal} host={host} label={p.label} allLabel={allLabel} {...(p.searchPlaceholder?{searchPlaceholder:p.searchPlaceholder}:{})} {...(p.countUnit?{countUnit:p.countUnit}:{})} {...(p.summaryUnit?{summaryUnit:p.summaryUnit}:{})} selected={p.selected} items={displayed} totalCount={totalCount} search={text} loading={p.loading===true||debouncing} {...(p.maxSelections!==undefined?{maxSelections:p.maxSelections}:{})} {...(p.resetKey!==undefined?{resetEpoch:p.resetKey}:{})} emptyMessage={!isRemote&&trimmed&&displayed.length===0?`没有匹配的${p.label}`:''} footer={<>{error&&<p className="fms-error" role="alert">{error}</p>}{!debouncing&&p.footer}</>} onOpenChange={visible=>{openRef.current=visible;setOpen(visible);setCommitted('');setError('');if(searchTimer.current!==null){clearTimeout(searchTimer.current);searchTimer.current=null;}if(visible)p.open?.();else p.close?.();}} onSearchChange={handleSearch} {...(p.next?{onLoadMore:p.next}:{})} {...(p.loadAllMatches?{onLoadAllMatches:p.loadAllMatches}:{})} onChange={next=>{setError('');try{p.change(next??[]);}catch(err){p.failure?.(err);setError(err instanceof Error?err.message:'选择更新失败，原选择已保留。');}}} onError={setError} onUnhandledError={err=>{p.failure?.(err);setError(err instanceof Error&&!(err instanceof HttpQueryError)?err.message:'完整筛选项读取失败，原选择已保留。');}}/>}</SourceControl>;
}
export function SalesReferenceFilter(p:{resetKey?:number;scope:ReadScope;reader:SalesReferenceReader;kind:SalesReferenceKind;label:string;selected:readonly SalesReference[];change:(value:readonly SalesReference[])=>void;onAccessFailure:(error:HttpQueryError)=>void}){
 const query=useMemo(()=>candidateQuery(p.scope,read=>p.reader.readReferences({...read,parameters:{...read.parameters,kind:p.kind,pageSize:20}})),[p.scope,p.reader,p.kind]);
 const {state,data,run,next,retry}=useCandidateScroll(query),selectedRef=useRef(p.selected);selectedRef.current=p.selected;
 useEffect(()=>query.cancel(),[query,p.resetKey]);
 useEffect(()=>{if(state.error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(state.error.kind))p.onAccessFailure(state.error);},[state.error]);
 const parsedTotal=data?.exactTotal!==undefined?Number(data.exactTotal):null,totalCount=parsedTotal!==null&&Number.isSafeInteger(parsedTotal)?parsedTotal:null;
 const loadAllMatches=async(term:string,abortSignal:AbortSignal,mode:'select'|'deselect')=>{const signal=AbortSignal.any([abortSignal,p.scope.signal]),items:SalesReference[]=[],merged=new Set(selectedRef.current.map(i=>i.id));let total:string|null=null;for(let page=1;;page++){if(signal.aborted)throw new DOMException('已取消','AbortError');const pageData=await p.reader.readReferences({parameters:{kind:p.kind,search:term,page,pageSize:20},signal,identity:p.scope.identity,routeInstanceId:p.scope.routeInstanceId,entityId:null});if(!p.scope.active||signal.aborted)throw new DOMException('已取消','AbortError');if(total!==null&&total!==pageData.exactTotal)throw Error('筛选项已更新，请重新搜索。');total=pageData.exactTotal;items.push(...pageData.items);if(mode==='select'){for(const row of pageData.items)merged.add(row.id);if(merged.size>SALES_QUERY_MAX_FILTER_IDS)throw new SelectionBudgetError(SALES_QUERY_MAX_FILTER_IDS);}if(BigInt(page)*20n>=BigInt(total)||pageData.items.length===0){if(BigInt(items.length)!==BigInt(total)||new Set(items.map(r=>r.id)).size!==items.length)throw Error('筛选项已更新，请重新搜索。');return items;}}};
 return <SourceMulti {...(p.resetKey===undefined?{}:{resetKey:p.resetKey})} failure={error=>{if(error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(error.kind))p.onAccessFailure(error);}} loadAllMatches={loadAllMatches} totalCount={totalCount} maxSelections={SALES_QUERY_MAX_FILTER_IDS} {...(p.kind==='warehouse'?{allLabel:'全部仓库',searchPlaceholder:'搜索仓库名称…',countUnit:'个仓库',summaryUnit:'仓'}:{})} label={p.label} selected={p.selected} items={data?.items??[]} change={p.change} open={()=>run()} close={()=>query.cancel()} search={value=>run(value)} next={next} loading={state.phase==='loading'} footer={<>{state.phase==='success'&&data?.exactTotal==='0'&&<div className="inv-filter-empty">没有匹配结果</div>}<CandidateScrollStatus hasRows={!!data?.items.length} phase={state.phase} message="候选读取失败" retry={retry}/></>}/>;
}
export function CategoryTags({summary,more}:{summary:NormalSalesRow['categorySummary'];more?:(anchor:HTMLButtonElement)=>void}){
 if(!summary)return <span className="tc-product-tags">分类统计未提供</span>;
 if(summary.basis==='UNKNOWN')return <span className="tc-product-tags" title="历史单据未记录分类；未按当前商品资料推断">历史未记录分类</span>;
 const text=(item:typeof summary.items[number])=>(item.categoryName??'待确认分类')+' '+item.value;
 const remaining=summary.categoryCount==null?null:BigInt(summary.categoryCount)-BigInt(summary.items.length),label=remaining===null?'更多分类':'+'+remaining+' 更多';
 return <span className="tc-product-tags" title={'按当前商品分类统计 · '+summary.items.map(text).join(' · ')}>{summary.items.map((item,index)=><span className="tc-product-tag" key={item.categoryId??index}>{text(item)}</span>)}{summary.hasMore&&(more?<button type="button" className="tc-product-tag tc-more-tag" onClick={event=>{event.stopPropagation();more(event.currentTarget);}} aria-haspopup="dialog">{label}</button>:<span className="tc-product-tag">{label}</span>)}</span>;
}

export function FullCategoryTags({summary}:{summary:NormalSalesRow['categorySummary']}){
 const [anchor,setAnchor]=useState<HTMLButtonElement|null>(null),pop=useRef<HTMLDivElement>(null);
 const close=(focus=false)=>{if(focus)anchor?.focus();setAnchor(null);};
 useEffect(()=>{setAnchor(null);},[summary]);
 useEffect(()=>{if(!anchor)return;const pointer=(e:PointerEvent)=>{if(!anchor.contains(e.target as Node)&&!pop.current?.contains(e.target as Node))close();};const key=(e:KeyboardEvent)=>{if(e.key==='Escape')close(true);};const scroll=(e:Event)=>{if(!pop.current?.contains(e.target as Node))close();};document.addEventListener('pointerdown',pointer);document.addEventListener('keydown',key);document.addEventListener('scroll',scroll,true);window.addEventListener('resize',scroll);return()=>{document.removeEventListener('pointerdown',pointer);document.removeEventListener('keydown',key);document.removeEventListener('scroll',scroll,true);window.removeEventListener('resize',scroll);};},[anchor]);
 const preview=summary?.basis==='CURRENT'?{...summary,items:summary.items.slice(0,3),hasMore:summary.items.length>3}:summary,r=anchor?.getBoundingClientRect();
 return <><CategoryTags summary={preview} more={target=>setAnchor(anchor===target?null:target)}/>{anchor&&r&&summary&&createPortal(<div ref={pop} className="tc-more-tags-pop" role="dialog" aria-label="其余商品信息" style={{left:Math.max(8,Math.min(r.left,innerWidth-240)),top:Math.max(8,Math.min(r.bottom+4,innerHeight-250))}}><strong>其余商品信息</strong>{summary.items.slice(3).map((item,index)=><span key={item.categoryId??index}>{item.categoryName??'待确认分类'} <b>{item.value}</b></span>)}</div>,document.body)}</>;
}
const ReferenceSelect=Select as unknown as ComponentType<Omit<SelectProps,'value'>&{value:SelectProps['value']|undefined}>;
export function ProposalReference(p:{session:SalesProposalSession;picker:SalesProposalSnapshot['picker'];active:boolean;label:string;placeholder?:string;selected:CurrentSalesReferenceItem|null;disabled:boolean;open:()=>void;close:()=>void;account?:boolean;recommendedId?:string;clear?:()=>void;afterSelect?:()=>void;select?:(id:string)=>Promise<boolean>}) {
 const picker=p.active?p.picker:null,items:CurrentSalesReferenceItem[]=(picker?.result?.items??[]).flatMap(item=>'paymentMethodId'in item?[item]:[]);
 const choices=items;
 const label=(row:CurrentSalesReferenceItem)=>p.account&&row.code&&!row.name.trimStart().startsWith(row.code)?row.code+' '+row.name:row.name;
 const customer=picker?.kind==='customer';
 const isRecommended=(row:CurrentSalesReferenceItem)=>p.account||customer?picker?.result?.recommendationAvailability==='AVAILABLE'&&row.isRecommended===true:row.id===p.recommendedId;
 const recommended=items.filter(isRecommended),grouped=recommended.length>0;
 return <SourceControl css={singleCss}>{(portal,host)=><ReferenceSelect className="ui-flat-select" aria-label={p.label} value={p.selected?.id} allowClear={!!p.clear} {...(p.clear?{onClear:p.clear}:{})} placeholder={p.placeholder??'请选择'+p.label} disabled={p.disabled} showSearch filterOption={false} popupVisible={p.active&&!!picker} loading={picker?.phase==='loading'} getPopupContainer={()=>portal} onFocus={event=>{
  const input=event.target;if(input instanceof HTMLInputElement){const view=input.closest<HTMLElement>('[role="combobox"]');if(view)view.tabIndex=-1;}
 }} triggerProps={{position:'bl',autoAlignPopupWidth:false,popupStyle:{width:Math.min(Math.max(host.getBoundingClientRect().width,300),Math.max(180,innerWidth-host.getBoundingClientRect().left-12))}}} renderFormat={()=> <span className="ui-single-tag">{p.selected?label(p.selected):''}</span>} onVisibleChange={visible=>{if(visible)p.open();else {const prior=p.picker;queueMicrotask(()=>{if(p.session.getSnapshot().picker===prior)p.close();});}}} onSearch={search=>p.active&&void p.session.search(search)} onChange={id=>{if(p.active&&typeof id==='string')void (p.select?p.select(id):p.session.select(id)).then(ok=>{if(ok)p.afterSelect?.();});}} onPopupScroll={target=>scrollCandidateEnd(target,()=>void p.session.loadMoreReferences())} dropdownRender={menu=><>{menu}<CandidateScrollStatus hasRows={items.length>0} phase={picker?.phase} message="读取失败" retry={()=>void p.session.retry()}/></>}>

 {grouped?[<Select.OptGroup key="recommended" label={customer?'推荐客户':p.account?'推荐':'当前用户（推荐）'}>{choices.filter(isRecommended).map(row=><Select.Option key={row.id} value={row.id}>{label(row)}</Select.Option>)}</Select.OptGroup>,<Select.OptGroup key="other" label={customer?'全部客户':p.account?'全部账户':'全部人员'}>{choices.filter(x=>!isRecommended(x)).map(row=><Select.Option key={row.id} value={row.id} disabled={!items.includes(row)}>{label(row)}</Select.Option>)}</Select.OptGroup>]:choices.map(row=><Select.Option key={row.id} value={row.id} disabled={!items.some(x=>x.id===row.id)}>{label(row)}</Select.Option>)}
 </ReferenceSelect>}</SourceControl>;
}
export function ProposalPopup(p:{owner:string;session:SalesProposalSession;picker:NonNullable<SalesProposalSnapshot['picker']>;spec?:'color'|'fit'|'size';selection?:Pick<SalesProposalEntry,'color'|'fit'|'size'|'defaultFit'>;scope:ReadScope;productReader:ProductReadOnlyReader;denied:(error:HttpQueryError)=>void;choose:(id:string)=>void}) {
 const [preview,setPreview]=useState<string|null>(null),picker=p.picker,products=(picker.result?.items??[]).flatMap(item=>'code'in item&&'retailPrice'in item?[item as CurrentFormProduct]:[]);
 const activeProduct=products.find(row=>row.id===preview)??products[0];
 const skus=picker.specSkus??[],groups=p.session.getSnapshot().sizeGroups.groups;
 const options: {id:string;name:string}[]=p.spec==='size'?groups.flatMap(group=>group.sizes.map(size=>({id:size.id,name:size.name}))) : p.spec?[...new Map<string,{id:string;name:string}>(documentSpecOptions(skus,p.spec,p.selection).map(row=>p.spec==='color'?[row.colorId,{id:row.colorId,name:row.colorName}]:[row.fitId,{id:row.fitId,name:row.fitName}])).values()]:[];
 const keydown=(event:React.KeyboardEvent<HTMLDivElement>)=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();p.session.closePicker();}if(event.key==='ArrowDown'||event.key==='ArrowUp'){const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-sale-candidate]')),index=buttons.indexOf(event.target as HTMLButtonElement);if(buttons.length){event.preventDefault();buttons[(index+(event.key==='ArrowDown'?1:buttons.length-1)+buttons.length)%buttons.length]?.focus();}}};
 return <div data-sale-picker-owner={p.owner} id={p.spec?undefined:'sale-inline-popup'} style={(p.spec?{position:'relative',width:'100%'}:{position:'relative',width:'100%','--pf-list-width':'280px'}) as React.CSSProperties} className={p.spec?'sale-spec-menu mx-spec-menu':'product-finder sale-inline-popup pf-inventory-style'} role="dialog" aria-label={p.spec?'选择'+({color:'颜色',fit:'版型',size:'尺码'}[p.spec]):'商品候选'} onKeyDown={keydown}>
 {!products.length&&picker.phase==='loading'?<p role="status">正在查找…</p>:!products.length&&picker.phase==='error'?<p role="alert">查询失败 <button className="btn" onClick={()=>void p.session.retry()}>重试</button></p>:p.spec?<><div className="mx-spec-menu-head">选择{{color:'颜色',fit:'版型',size:'尺码'}[p.spec]}<span>{options.length} 项</span></div><div className="mx-spec-menu-options" role="listbox">{options.map(option=><button type="button" className="btn" role="option" aria-selected={p.selection?.[p.spec!]?.id===option.id} data-sale-candidate data-mx-spec-option={option.id} key={option.id} onClick={()=>p.choose(option.id)}><span>{option.name}</span>{p.selection?.[p.spec!]?.id===option.id&&<span aria-hidden>✓</span>}</button>)}{!options.length&&<p>本组暂无可用规格</p>}</div></>:<div className="pf-layout"><div className="pf-results"><div className="pf-list" role="listbox" onScroll={e=>scrollCandidateEnd(e.currentTarget,()=>void p.session.loadMoreProducts())}><div className="pf-heading"><span>商品款号</span><span>商品名称</span></div>{products.map(row=><button type="button" data-sale-candidate data-finder-option={row.id} data-inline-option={row.id} key={row.id} role="option" aria-selected={activeProduct?.id===row.id} onMouseEnter={()=>setPreview(row.id)} onFocus={()=>setPreview(row.id)} onMouseDown={e=>e.preventDefault()} onClick={()=>p.choose(row.id)}><strong title={row.code}><FinderMatch text={row.code} search={picker.search}/></strong><span title={row.name}>{row.name}</span></button>)}{!products.length&&<p>没有匹配结果，请继续输入</p>}</div><FinderProgress loaded={products.length} total={picker.result?.exactTotal??0n} phase={picker.phase} retry={()=>void p.session.retry()}/></div>{activeProduct&&<aside className="pf-preview"><ProductCandidatePreview key={activeProduct.id} productId={activeProduct.id} reader={p.productReader} scope={p.scope} portal={document.body} interactionOwner={p.owner} onAccessFailure={p.denied}/></aside>}</div>}
 </div>;
}
export function ProposalTrigger(p:{visible:boolean;popup:()=>ReactNode;close:()=>void;children:ReactNode;spec?:boolean;width?:number}) {
 const trigger=useRef<HTMLElement|null>(null),menu=useRef<HTMLDivElement|null>(null),pending=useRef<'first'|'last'|null>(null);
 const focusOption=()=>{if(!p.visible||!pending.current)return;const options=menu.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)');if(options?.length){options[pending.current==='first'?0:options.length-1]?.focus();pending.current=null;}};
 useLayoutEffect(()=>{if(!p.visible)pending.current=null;else focusOption();});
 const escape=(event:React.KeyboardEvent)=>{event.preventDefault();event.stopPropagation();pending.current=null;p.close();if(trigger.current?.isConnected)trigger.current.focus({preventScroll:true});};
 const popupKey=(event:React.KeyboardEvent<HTMLDivElement>)=>{
  if(event.nativeEvent.isComposing||event.keyCode===229)return;
  if(event.key==='Escape'){escape(event);return;}
  const options=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)'));
  if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();event.stopPropagation();const index=options.indexOf(event.target as HTMLButtonElement),next=index<0?(event.key==='ArrowDown'?0:options.length-1):(index+(event.key==='ArrowDown'?1:-1)+options.length)%options.length;options[next]?.focus();}
  else if(event.key==='Enter'&&options.includes(event.target as HTMLButtonElement)){event.preventDefault();event.stopPropagation();(event.target as HTMLButtonElement).click();}
 };
 type ChildProps={disabled?:boolean;onKeyDown?:(event:React.KeyboardEvent<HTMLElement>)=>void;onClickCapture?:(event:React.MouseEvent<HTMLElement>)=>void};
 let child=p.children;
 if(p.spec&&isValidElement<ChildProps>(child)){
  const original=child.props;
  child=cloneElement(child,{onClickCapture:event=>{trigger.current=event.currentTarget;original.onClickCapture?.(event);},onKeyDown:event=>{
   trigger.current=event.currentTarget;
   if(event.nativeEvent.isComposing||event.keyCode===229)return;
   if(p.visible&&event.key==='Escape'){escape(event);return;}
   if(['ArrowDown','ArrowUp','Enter',' '].includes(event.key)){
    event.preventDefault();pending.current=event.key==='ArrowUp'?'last':'first';
    if(p.visible)focusOption();else event.currentTarget.click();
    return;
   }
   original.onKeyDown?.(event);
  }});
 }
 if(isValidElement<{disabled?:boolean}>(p.children)&&p.children.props.disabled)return <>{p.children}</>;
 return <Trigger popupVisible={p.visible} trigger={[]} position="bl" updateOnScroll={!!p.spec} popup={p.spec?()=> <div ref={node=>{menu.current=node;focusOption();}} onKeyDownCapture={popupKey}>{p.popup()}</div>:p.popup} unmountOnExit autoAlignPopupWidth={false} popupStyle={{width:p.width??(p.spec?250:660),maxWidth:'calc(100vw - 16px)'}} onVisibleChange={visible=>{if(!visible)p.close();}}>{child}</Trigger>;
}
export async function resolveInventorySourceRoute({ http, scope, entry, signal: clickSignal }: {
 readonly http: HttpQueryOptions; readonly scope: ReadScope; readonly entry: InventoryLedgerEntry; readonly signal?: AbortSignal;
}): Promise<string | null> {
 const signal=clickSignal?AbortSignal.any([scope.signal,clickSignal]):scope.signal;
 const active=()=>scope.active&&!signal.aborted;
 if(!active())return null;
 const source=entry.source;
 let kind:'sales'|'transfers',id:string;
 try{
  if(source.kind==='SALES'&&source.salesId!==null){kind='sales';id=entityId('sales',source.salesId);}
  else if(source.kind==='TRANSFER'&&source.transferId!==null){kind='transfers';id=entityId('transfer',source.transferId);}
  else return null;
 }catch{return null;}
 const read=<P,>(parameters:P):QueryRead<P>=>({parameters,signal,identity:scope.identity,routeInstanceId:scope.routeInstanceId,entityId:scope.entityId});
 try{
  let route:string;
  if(kind==='sales'){
   const detail=await createSalesHttpReader(http).readDetail(read({salesId:entityId('sales',id)}));
   route='sales/view/'+encodeURIComponent(detail.document.header.id);
  }else{
   const detail=await createTransferHttpReader(http).readDetail(read({transferId:entityId('transfer',id)}));
   route='transfer/view/'+encodeURIComponent(detail.document.header.id);
  }
  return active()?route:null;
 }catch(error){if(!active()||error instanceof HttpQueryError&&error.kind==='not-found')return null;throw error;}
}
