import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  StocktakeDetailResponse,
  StocktakeListItem,
  StocktakeListResponse,
  StocktakeProductOption,
  StocktakeReferences,
} from '../../../../../../packages/application/src/stocktake-ports.ts';
import type { StocktakeStatus } from '../../../../../../packages/domain/src/stocktake.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import { HttpQueryError } from '../../../transport/http-query.ts';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';
import type { Navigate } from '../common/feature-contracts.ts';
import { PageLoadingSkeleton } from '../common/loading-states.tsx';
import { Pagination } from '../common/ui/pagination.tsx';
import { DocumentDetailBack } from '../documents/document-detail-back.tsx';
import { SourceDate } from '../documents/source-controls.tsx';
import type { StocktakeHttpClient } from '../../../stocktake/client.ts';

interface EditableLine {
  readonly skuId: string;
  readonly skuCode: string;
  readonly productCode: string;
  readonly productName: string;
  readonly colorName: string;
  readonly fitName: string;
  readonly sizeName: string;
  readonly bookQuantity: string;
  readonly bookStocktakeSeq: number;
  readonly countedQuantity: string;
  readonly notes: string;
}

const STATUS_LABELS: Readonly<Record<StocktakeStatus, string>> = { DRAFT: '草稿', APPROVED: '已审核', VOID: '已作废' };
const shanghaiToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now());
const parseSignedInt = (s: string): bigint | null => (/^-?\d+$/.test(s.trim()) ? BigInt(s.trim()) : null);

export function StocktakeListPage(p: {
  readonly scope: ReadScope;
  readonly client: StocktakeHttpClient;
  readonly navigate: Navigate;
  readonly denied: (err: HttpQueryError) => void;
}) {
  const [refs, setRefs] = useState<StocktakeReferences | null>(null);
  const [warehouseId, setWarehouseId] = useState('');
  const [status, setStatus] = useState<StocktakeStatus | ''>('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState({ warehouseId: '', status: '' as StocktakeStatus | '', dateFrom: '', dateTo: '', search: '' });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<20 | 50 | 100>(50);
  const [data, setData] = useState<StocktakeListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const reqSeqRef = useRef(0);

  const handleErr = useCallback((err: unknown) => {
    if (p.scope.signal.aborted) return;
    if (err instanceof HttpQueryError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) { p.denied(err); return; }
    setError(err instanceof Error && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '盘点单列表加载失败，请重试。');
  }, [p]);

  useEffect(() => {
    void p.client.readReferences(p.scope.signal).then(r => { if (!p.scope.signal.aborted) setRefs(r); }, handleErr);
  }, [p.client, p.scope.signal, handleErr]);

  const load = useCallback(async () => {
    if (applied.dateFrom && applied.dateTo && applied.dateFrom > applied.dateTo) {
      setError('开始日期不能晚于结束日期');
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true); setError('');
    try {
      const res = await p.client.readList({
        search: applied.search.trim(),
        status: applied.status || null,
        warehouseId: applied.warehouseId || null,
        dateFrom: applied.dateFrom || null,
        dateTo: applied.dateTo || null,
        page,
        pageSize,
      }, p.scope.signal);
      if (seq === reqSeqRef.current && !p.scope.signal.aborted) setData(res);
    } catch (err) {
      if (seq === reqSeqRef.current) handleErr(err);
    } finally {
      if (seq === reqSeqRef.current && !p.scope.signal.aborted) setLoading(false);
    }
  }, [p.client, p.scope.signal, applied, page, pageSize, handleErr]);

  useEffect(() => { void load(); }, [load]);

  const openItem = (item: StocktakeListItem) => {
    const sub = item.status === 'DRAFT' ? 'edit' : 'view';
    void p.navigate(`stocktake/${sub}/${encodeURIComponent(item.id)}`);
  };

  return (
    <section className="tc-list">
      <div className="tc-head">
        <h1>盘点单</h1>
        <div className="tc-actions">
          <button type="button" className="btn primary" onClick={() => void p.navigate('stocktake/new')}>+ 新增盘点单</button>
        </div>
      </div>
      <form id="stocktake-filter" className="tc-filter" onSubmit={e => e.preventDefault()} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end', marginBottom: 12 }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span>盘点仓库</span>
          <select className="input" value={warehouseId} onChange={e => setWarehouseId(e.target.value)} style={{ minWidth: 168, height: 32 }}>
            <option value="">全部仓库</option>
            {(refs?.warehouses ?? []).map(w => <option key={w.id} value={w.id}>{w.label}</option>)}
          </select>
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span>单据状态</span>
          <select className="input" value={status} onChange={e => setStatus(e.target.value as StocktakeStatus | '')} style={{ minWidth: 120, height: 32 }}>
            <option value="">全部状态</option>
            <option value="DRAFT">草稿</option>
            <option value="APPROVED">已审核</option>
            <option value="VOID">已作废</option>
          </select>
        </label>
        <SourceDate label="开始日期" value={dateFrom} change={setDateFrom} />
        <SourceDate label="结束日期" value={dateTo} change={setDateTo} />
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span>关键词</span>
          <input className="input" value={search} onChange={e => setSearch(e.target.value)} placeholder="盘点单号 / 备注" style={{ minWidth: 180, height: 32 }} />
        </label>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn primary" disabled={loading} onClick={() => { setPage(1); setApplied({ warehouseId, status, dateFrom, dateTo, search }); }}>查询</button>
          <button type="button" className="btn" disabled={loading} onClick={() => { setWarehouseId(''); setStatus(''); setDateFrom(''); setDateTo(''); setSearch(''); setPage(1); setApplied({ warehouseId: '', status: '', dateFrom: '', dateTo: '', search: '' }); }}>重置</button>
        </div>
      </form>
      {error && <p role="alert" style={{ color: '#cb2634', marginBottom: 10 }}>{error}</p>}
      <div className="table-scroll" aria-busy={loading}>
        <table>
          <thead>
            <tr>
              <th>盘点单号</th>
              <th>业务日期</th>
              <th>盘点仓库</th>
              <th>经手人</th>
              <th>规格行数</th>
              <th>账面合计</th>
              <th>实盘合计</th>
              <th>盈亏差异</th>
              <th>状态</th>
              <th>备注</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {loading && !data ? (
              <tr><td colSpan={11} style={{ textAlign: 'center', padding: 24 }}>正在读取盘点单列表…</td></tr>
            ) : !data || data.items.length === 0 ? (
              <tr><td colSpan={11} style={{ textAlign: 'center', padding: 24 }}>暂无符合条件的盘点单</td></tr>
            ) : data.items.map(item => {
              const v = parseSignedInt(item.totalVarianceQuantity) ?? 0n;
              return (
                <tr key={item.id}>
                  <td><a href={`#stocktake/${item.status === 'DRAFT' ? 'edit' : 'view'}/${encodeURIComponent(item.id)}`} onClick={e => { e.preventDefault(); openItem(item); }}>{item.number}</a></td>
                  <td>{item.businessDate}</td>
                  <td>{item.warehouseName}</td>
                  <td>{item.responsibleStaffName ?? '—'}</td>
                  <td>{item.lineCount}</td>
                  <td>{item.totalBookQuantity}</td>
                  <td>{item.totalCountedQuantity}</td>
                  <td style={{ color: v > 0n ? '#009a29' : v < 0n ? '#cb2634' : undefined, fontWeight: v !== 0n ? 600 : 400 }}>{v > 0n ? `+${item.totalVarianceQuantity}` : item.totalVarianceQuantity}</td>
                  <td>{STATUS_LABELS[item.status]}</td>
                  <td>{item.notes || '—'}</td>
                  <td><button type="button" className="btn" onClick={() => openItem(item)}>{item.status === 'DRAFT' ? '编辑' : '查看'}</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {data && (
        <footer style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
          <span>共 <strong>{data.total}</strong> 张盘点单</span>
          <Pagination page={data.page} size={pageSize} total={data.total} busy={loading} unit="张" pageSizes={[20, 50, 100]} selectLabel="每页盘点单数" change={next => setPage(next)} sizeChange={next => { setPageSize(next as 20 | 50 | 100); setPage(1); }} />
        </footer>
      )}
    </section>
  );
}

export function StocktakeDocumentPage(p: {
  readonly stocktakeId: string | null;
  readonly currentStaffId: string | null;
  readonly scope: ReadScope;
  readonly client: StocktakeHttpClient;
  readonly newRequestKey: () => string;
  readonly navigate: Navigate;
  readonly notify: (msg: string) => void;
  readonly denied: (err: HttpQueryError) => void;
  readonly onDirtyChange: (dirty: boolean) => void;
  readonly onWritingChange: (writing: boolean) => void;
}) {
  const [refs, setRefs] = useState<StocktakeReferences | null>(null);
  const [detail, setDetail] = useState<StocktakeDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);
  const [syncingBookStock, setSyncingBookStock] = useState(false);
  const [uncertainSave, setUncertainSave] = useState(false);
  const uncertainSaveRef = useRef(false);

  const [warehouseId, setWarehouseId] = useState('');
  const [businessDate, setBusinessDate] = useState(shanghaiToday);
  const [responsibleStaffId, setResponsibleStaffId] = useState(p.currentStaffId ?? '');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<readonly EditableLine[]>([]);
  const linesRef = useRef<readonly EditableLine[]>([]);
  const applyLines = useCallback((next: readonly EditableLine[] | ((prev: readonly EditableLine[]) => readonly EditableLine[])) => {
    const resolved = typeof next === 'function' ? next(linesRef.current) : next;
    linesRef.current = resolved;
    setLines(resolved);
  }, []);
  const [dirty, setDirty] = useState(false);

  const [barcodeInput, setBarcodeInput] = useState('');
  const [inFlightScans, setInFlightScans] = useState(0);
  const [productSearch, setProductSearch] = useState('');
  const [productResults, setProductResults] = useState<readonly StocktakeProductOption[]>([]);
  const [productSearching, setProductSearching] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'VOID' | 'UNAPPROVE' | null>(null);
  const pendingKeyRef = useRef<string | null>(null);
  const pendingTransitionRef = useRef<{ action: 'APPROVE' | 'UNAPPROVE' | 'VOID'; id: string; version: number; key: string } | null>(null);
  const warehouseEpochRef = useRef(0);
  const savedDraftRef = useRef<{ id: string; version: number; number: string } | null>(null);

  const setUncertain = (v: boolean) => { uncertainSaveRef.current = v; setUncertainSave(v); };
  const markDirty = (next = true) => { if (next && !uncertainSaveRef.current) pendingKeyRef.current = null; setDirty(next); p.onDirtyChange(next); };
  const markWriting = (next: boolean) => { setSaving(next); p.onWritingChange(next); };

  const handleErr = useCallback((err: unknown, fatal = false) => {
    if (p.scope.signal.aborted) return;
    if (err instanceof HttpQueryError && (err.kind === 'unauthenticated' || err.kind === 'forbidden')) { p.denied(err); return; }
    const msg = err instanceof Error && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '盘点操作未完成，请稍后重试。';
    if (fatal) setLoadError(msg); else setActionError(msg);
  }, [p]);

  const hydrateFromDetail = useCallback((d: StocktakeDetailResponse) => {
    warehouseEpochRef.current += 1;
    savedDraftRef.current = { id: d.header.id, version: d.header.version, number: d.header.number };
    setDetail(d);
    setWarehouseId(d.header.warehouseId);
    setBusinessDate(d.header.businessDate);
    setResponsibleStaffId(d.header.responsibleStaffId ?? '');
    setNotes(d.header.notes);
    applyLines(d.lines.map(l => ({
      skuId: l.skuId, skuCode: l.skuCode, productCode: l.productCode, productName: l.productName,
      colorName: l.colorName, fitName: l.fitName, sizeName: l.sizeName,
      bookQuantity: l.bookQuantity, bookStocktakeSeq: l.bookStocktakeSeq,
      countedQuantity: l.countedQuantity, notes: l.notes,
    })));
    setDirty(false);
    p.onDirtyChange(false);
  }, [p]);

  const reloadAll = useCallback(async () => {
    setLoading(true); setLoadError('');
    try {
      const [rf, dt] = await Promise.all([
        p.client.readReferences(p.scope.signal),
        p.stocktakeId ? p.client.readDetail(p.stocktakeId, p.scope.signal) : Promise.resolve(null),
      ]);
      if (p.scope.signal.aborted) return;
      setRefs(rf);
      if (dt) hydrateFromDetail(dt);
      else if (rf.warehouses[0] && !warehouseId) setWarehouseId(rf.warehouses[0].id);
    } catch (err) {
      handleErr(err, true);
    } finally {
      if (!p.scope.signal.aborted) setLoading(false);
    }
  }, [p.client, p.scope.signal, p.stocktakeId, hydrateFromDetail, handleErr, warehouseId]);

  useEffect(() => { void reloadAll(); }, [p.stocktakeId]);

  const status: StocktakeStatus = detail?.header.status ?? 'DRAFT';
  const editable = status === 'DRAFT';
  const formLocked = saving || uncertainSave;

  const handleWarehouseChange = (nextWh: string) => {
    if (formLocked || nextWh === warehouseId || detail !== null || savedDraftRef.current !== null) return;
    warehouseEpochRef.current += 1;
    setWarehouseId(nextWh);
    setProductResults([]);
    if (linesRef.current.length > 0) {
      applyLines([]);
      p.notify('切换盘点仓库已清空原仓库明细，请重新添加本仓商品');
    }
    markDirty(true);
  };

  const handleScanBarcode = async () => {
    if (formLocked) return;
    const code = barcodeInput.trim();
    if (!code) return;
    if (!warehouseId) { setActionError('请先选择盘点仓库'); return; }
    const reqWarehouseId = warehouseId;
    const reqEpoch = warehouseEpochRef.current;
    setBarcodeInput('');
    setActionError('');
    setInFlightScans(n => n + 1);
    try {
      const res = await p.client.scanBarcode(reqWarehouseId, code, p.scope.signal);
      if (reqEpoch !== warehouseEpochRef.current || p.scope.signal.aborted) return;
      if (res.state !== 'FOUND' || !res.sku) {
        setActionError(res.state === 'DISABLED' ? `条码 ${code} 对应商品规格已停用` : res.state === 'AMBIGUOUS' ? `条码 ${code} 匹配多个商品规格，请按款号搜索选择` : `未找到条码 ${code} 对应的商品规格`);
        return;
      }
      const sku = res.sku;
      const prev = linesRef.current;
      const idx = prev.findIndex(x => x.skuId === sku.skuId);
      if (idx >= 0) {
        const cur = parseSignedInt(prev[idx]!.countedQuantity);
        if (cur === null || cur < 0n) {
          setActionError(`${sku.productCode}（${sku.colorName} ${sku.sizeName}）当前实盘数量格式无效，请先修正为非负整数后再扫码`);
          return;
        }
        applyLines(prev.map((x, i) => i === idx ? { ...x, countedQuantity: String(cur + 1n) } : x));
      } else {
        applyLines([...prev, { skuId: sku.skuId, skuCode: sku.skuCode, productCode: sku.productCode, productName: sku.productName, colorName: sku.colorName, fitName: sku.fitName, sizeName: sku.sizeName, bookQuantity: sku.bookQuantity, bookStocktakeSeq: sku.bookStocktakeSeq, countedQuantity: '1', notes: '' }]);
      }
      markDirty(true);
    } catch (err) {
      if (reqEpoch === warehouseEpochRef.current) handleErr(err);
    } finally {
      if (!p.scope.signal.aborted) setInFlightScans(n => Math.max(0, n - 1));
    }
  };

  const searchProducts = async () => {
    if (formLocked) return;
    if (!warehouseId) { setActionError('请先选择盘点仓库'); return; }
    const reqWarehouseId = warehouseId;
    const reqEpoch = warehouseEpochRef.current;
    setProductSearching(true); setActionError('');
    try {
      const res = await p.client.readProducts({ warehouseId: reqWarehouseId, search: productSearch.trim(), page: 1, pageSize: 20 }, p.scope.signal);
      if (reqEpoch === warehouseEpochRef.current && !p.scope.signal.aborted) setProductResults(res.items);
    } catch (err) {
      if (reqEpoch === warehouseEpochRef.current) handleErr(err);
    } finally {
      if (!p.scope.signal.aborted) setProductSearching(false);
    }
  };

  const addProductSkus = (prod: StocktakeProductOption) => {
    if (formLocked) return;
    applyLines(prev => {
      const seen = new Set(prev.map(l => l.skuId));
      const added: EditableLine[] = prod.skus.filter(s => !seen.has(s.skuId)).map(s => ({
        skuId: s.skuId, skuCode: s.skuCode, productCode: prod.productCode, productName: prod.name,
        colorName: s.colorName, fitName: s.fitName, sizeName: s.sizeName,
        bookQuantity: s.bookQuantity, bookStocktakeSeq: s.bookStocktakeSeq,
        countedQuantity: '0',
        notes: '',
      }));
      return added.length > 0 ? [...prev, ...added] : prev;
    });
    markDirty(true);
  };

  const refreshBookStock = async () => {
    if (!warehouseId || lines.length === 0 || formLocked || syncingBookStock) return;
    const reqWarehouseId = warehouseId;
    const reqEpoch = warehouseEpochRef.current;
    setSyncingBookStock(true);
    setActionError('');
    try {
      const skuIds = lines.map(l => l.skuId);
      const map = new Map<string, { bookQuantity: string; bookStocktakeSeq: number }>();
      for (let i = 0; i < skuIds.length; i += 500) {
        const res = await p.client.readBookStock(reqWarehouseId, skuIds.slice(i, i + 500), p.scope.signal);
        if (reqEpoch !== warehouseEpochRef.current || uncertainSaveRef.current || p.scope.signal.aborted) return;
        for (const item of res.items) map.set(item.skuId, item);
      }
      if (uncertainSaveRef.current) return;
      applyLines(prev => prev.map(l => {
        const latest = map.get(l.skuId);
        return latest ? { ...l, bookQuantity: latest.bookQuantity, bookStocktakeSeq: latest.bookStocktakeSeq } : l;
      }));
      markDirty(true);
      p.notify('已同步最新账面库存');
    } catch (err) {
      if (reqEpoch === warehouseEpochRef.current && !uncertainSaveRef.current) handleErr(err);
    } finally {
      if (!p.scope.signal.aborted) setSyncingBookStock(false);
    }
  };

  const totals = useMemo(() => {
    let book = 0n, counted = 0n;
    for (const l of lines) {
      book += parseSignedInt(l.bookQuantity) ?? 0n;
      counted += parseSignedInt(l.countedQuantity) ?? 0n;
    }
    return { book, counted, variance: counted - book };
  }, [lines]);

  const executeSave = async (approveAfterSave: boolean) => {
    if (saving || syncingBookStock) return;
    if (inFlightScans > 0) { setActionError('扫码查询尚未完成，请稍候再提交'); return; }
    if (!warehouseId) { setActionError('请选择盘点仓库'); return; }
    if (!businessDate) { setActionError('请选择业务日期'); return; }
    if (lines.length === 0) { setActionError('请至少添加一条盘点商品规格'); return; }
    for (let i = 0; i < lines.length; i++) {
      const c = parseSignedInt(lines[i]!.countedQuantity);
      if (c === null || c < 0n) { setActionError(`第 ${i + 1} 行实盘数量须为大于等于 0 的整数`); return; }
    }
    setActionError('');
    warehouseEpochRef.current += 1;
    const reqKey = pendingKeyRef.current ?? p.newRequestKey();
    pendingKeyRef.current = reqKey;
    markWriting(true);
    const knownId = savedDraftRef.current?.id ?? detail?.header.id ?? null;
    const knownVersion = savedDraftRef.current?.version ?? detail?.header.version ?? null;
    try {
      const saved = await p.client.saveDraft(reqKey, knownVersion, {
        stocktakeId: knownId,
        warehouseId,
        businessDate,
        responsibleStaffId: responsibleStaffId || null,
        notes,
        lines: lines.map(l => ({
          skuId: l.skuId,
          bookQuantity: l.bookQuantity,
          bookStocktakeSeq: l.bookStocktakeSeq,
          countedQuantity: (parseSignedInt(l.countedQuantity) ?? 0n).toString(),
          notes: l.notes,
        })),
      }, p.scope.signal);
      pendingKeyRef.current = null;
      setUncertain(false);
      savedDraftRef.current = { id: saved.stocktakeId, version: saved.version, number: saved.number };
      setDetail(prev => prev ? { ...prev, header: { ...prev.header, number: saved.number, version: saved.version, status: saved.status } } : prev);
      markDirty(false);
      if (approveAfterSave) {
        const approveKey = p.newRequestKey();
        pendingTransitionRef.current = { action: 'APPROVE', id: saved.stocktakeId, version: saved.version, key: approveKey };
        try {
          await p.client.transition('APPROVE', approveKey, saved.stocktakeId, saved.version, p.scope.signal);
          pendingTransitionRef.current = null;
          p.notify(`盘点单 ${saved.number} 已审核过账`);
          markWriting(false);
          void p.navigate(`stocktake/view/${encodeURIComponent(saved.stocktakeId)}`);
          return;
        } catch (approveErr) {
          if (approveErr instanceof HttpQueryError && approveErr.status !== null && approveErr.status >= 400 && approveErr.status < 500) {
            pendingTransitionRef.current = null;
          }
          try {
            const freshDraft = await p.client.readDetail(saved.stocktakeId, p.scope.signal);
            hydrateFromDetail(freshDraft);
            if (freshDraft.header.status !== 'DRAFT') pendingTransitionRef.current = null;
          } catch {}
          markWriting(false);
          if (!p.stocktakeId) void p.navigate(`stocktake/edit/${encodeURIComponent(saved.stocktakeId)}`);
          handleErr(approveErr);
          return;
        }
      }
      p.notify(`已保存盘点草稿 ${saved.number}`);
      try {
        const fresh = await p.client.readDetail(saved.stocktakeId, p.scope.signal);
        hydrateFromDetail(fresh);
      } catch (refreshErr) {
        handleErr(refreshErr);
      }
      markWriting(false);
      if (!p.stocktakeId) void p.navigate(`stocktake/edit/${encodeURIComponent(saved.stocktakeId)}`);
    } catch (err) {
      if (err instanceof HttpQueryError && ((err.status !== null && err.status >= 400 && err.status < 500) || err.code === 'REQUEST_TOO_LARGE')) {
        pendingKeyRef.current = null;
        setUncertain(false);
      } else {
        setUncertain(true);
      }
      markWriting(false);
      handleErr(err);
    }
  };

  const executeTransition = async (action: 'APPROVE' | 'UNAPPROVE' | 'VOID') => {
    const targetId = savedDraftRef.current?.id ?? detail?.header.id ?? null;
    const targetVersion = savedDraftRef.current?.version ?? detail?.header.version ?? null;
    if (!targetId || targetVersion === null || saving || syncingBookStock) return;
    if (inFlightScans > 0) { setActionError('扫码查询尚未完成，请稍候再提交'); return; }
    setActionError('');
    const prevT = pendingTransitionRef.current;
    const transitionKey = (prevT && prevT.action === action && prevT.id === targetId && prevT.version === targetVersion)
      ? prevT.key
      : p.newRequestKey();
    pendingTransitionRef.current = { action, id: targetId, version: targetVersion, key: transitionKey };
    markWriting(true);
    try {
      const res = await p.client.transition(action, transitionKey, targetId, targetVersion, p.scope.signal);
      pendingTransitionRef.current = null;
      savedDraftRef.current = { id: res.stocktakeId, version: res.version, number: res.number };
      setDetail(prev => prev ? { ...prev, header: { ...prev.header, number: res.number, version: res.version, status: res.status } } : prev);
      setConfirmAction(null);
      markDirty(false);
      if (action === 'VOID') {
        markWriting(false);
        p.notify(`盘点单 ${res.number} 已作废`);
        void p.navigate('stocktake');
        return;
      }
      p.notify(action === 'APPROVE' ? `盘点单 ${res.number} 已审核生效` : `盘点单 ${res.number} 已弃审退回草稿`);
      try {
        const fresh = await p.client.readDetail(targetId, p.scope.signal);
        hydrateFromDetail(fresh);
      } catch (refreshErr) {
        handleErr(refreshErr);
      }
      markWriting(false);
      void p.navigate(`stocktake/${action === 'APPROVE' ? 'view' : 'edit'}/${encodeURIComponent(targetId)}`);
    } catch (err) {
      if (err instanceof HttpQueryError && err.status !== null && err.status >= 400 && err.status < 500) {
        pendingTransitionRef.current = null;
      }
      if (!(err instanceof HttpQueryError) || err.status === null || err.status >= 500 || err.status === 409) {
        try {
          const fresh = await p.client.readDetail(targetId, p.scope.signal);
          hydrateFromDetail(fresh);
          pendingTransitionRef.current = null;
        } catch {}
      }
      setConfirmAction(null);
      markWriting(false);
      handleErr(err);
    }
  };

  if (loading) {
    return <PageLoadingSkeleton variant="form" title={p.stocktakeId ? '盘点单详情' : '新增盘点单'} label="正在读取盘点资料…" backAction={<DocumentDetailBack onBack={() => void p.navigate('stocktake')} />} />;
  }
  if (loadError) {
    return (
      <section className="tc-workbench tc-editor">
        <div className="tc-head"><DocumentDetailBack onBack={() => void p.navigate('stocktake')} /><h1>盘点单</h1></div>
        <p role="alert">{loadError} <button type="button" className="btn" onClick={() => void reloadAll()}>重试</button></p>
      </section>
    );
  }

  return (
    <section className="tc-workbench tc-editor">
      <div className="tc-head">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <DocumentDetailBack onBack={() => void p.navigate('stocktake')} />
          <h1>{detail ? `盘点单 ${detail.header.number}` : '新增盘点单'}</h1>
          <span className="badge">{STATUS_LABELS[status]}</span>
        </div>
        <div className="tc-actions" style={{ display: 'flex', gap: 8 }}>
          {editable && lines.length > 0 && <button type="button" className="btn" disabled={formLocked || inFlightScans > 0 || syncingBookStock} onClick={() => void refreshBookStock()}>{syncingBookStock ? '同步中…' : '同步最新账面库存'}</button>}
          {editable && <button type="button" className="btn" disabled={saving || inFlightScans > 0 || syncingBookStock} onClick={() => void executeSave(false)}>{saving ? '保存中…' : uncertainSave ? '重试确认保存' : '保存草稿'}</button>}
          {editable && <button type="button" className="btn primary" disabled={saving || inFlightScans > 0 || syncingBookStock} onClick={() => void (detail && !dirty && !uncertainSave ? executeTransition('APPROVE') : executeSave(true))}>{saving ? '处理中…' : '审核过账'}</button>}
          {editable && detail && <button type="button" className="btn danger" disabled={formLocked || inFlightScans > 0 || syncingBookStock} onClick={() => setConfirmAction('VOID')}>作废</button>}
          {status === 'APPROVED' && detail && <button type="button" className="btn" disabled={saving} onClick={() => setConfirmAction('UNAPPROVE')}>弃审退回草稿</button>}
        </div>
      </div>

      {actionError && <p role="alert" style={{ color: '#cb2634', marginBottom: 10 }}>{actionError}</p>}
      {uncertainSave && <p role="status" style={{ color: '#b45309', marginBottom: 10 }}>上次保存尚未收到服务端确认，表单已锁定以防重复建单，请点击「重试确认保存」或返回列表核对。</p>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12, marginBottom: 14, padding: 12, border: '1px solid #e5e6eb', borderRadius: 6, background: '#fff' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span>盘点仓库 *</span>
          {editable && !detail && !savedDraftRef.current ? (
            <select className="input" disabled={formLocked} value={warehouseId} onChange={e => handleWarehouseChange(e.target.value)} style={{ height: 32 }}>
              <option value="">请选择盘点仓库</option>
              {(refs?.warehouses ?? []).map(w => <option key={w.id} value={w.id}>{w.label}</option>)}
            </select>
          ) : <strong>{detail?.header.warehouseName ?? refs?.warehouses.find(w => w.id === warehouseId)?.label ?? '—'}</strong>}
        </label>
        <div>
          {editable ? <SourceDate label="业务日期" required value={businessDate} disabled={formLocked} change={v => { setBusinessDate(v); markDirty(true); }} /> : <div style={{ fontSize: 12 }}><span>业务日期</span><div><strong>{detail?.header.businessDate}</strong></div></div>}
        </div>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span>经手人</span>
          {editable ? (
            <select className="input" disabled={formLocked} value={responsibleStaffId} onChange={e => { setResponsibleStaffId(e.target.value); markDirty(true); }} style={{ height: 32 }}>
              <option value="">未指定</option>
              {(refs?.staff ?? []).map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          ) : <strong>{detail?.header.responsibleStaffName ?? '—'}</strong>}
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
          <span>单据备注</span>
          {editable ? <input className="input" disabled={formLocked} value={notes} onChange={e => { setNotes(e.target.value); markDirty(true); }} placeholder="盘点原因或区域备注" style={{ height: 32 }} /> : <span>{detail?.header.notes || '—'}</span>}
        </label>
      </div>

      {editable && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 12, padding: 12, border: '1px solid #e5e6eb', borderRadius: 6, background: '#f7f8fa' }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input className="input" disabled={formLocked} value={barcodeInput} onChange={e => setBarcodeInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void handleScanBarcode(); } }} placeholder="扫描或输入条码，回车累加实盘" style={{ width: 240, height: 32 }} />
            <button type="button" className="btn" disabled={formLocked} onClick={() => void handleScanBarcode()}>扫码带入</button>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input className="input" disabled={formLocked} value={productSearch} onChange={e => setProductSearch(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void searchProducts(); } }} placeholder="按货号或品名搜索添加规格" style={{ width: 240, height: 32 }} />
            <button type="button" className="btn" disabled={formLocked || productSearching} onClick={() => void searchProducts()}>{productSearching ? '搜索中…' : '查找商品'}</button>
          </div>
          {productResults.length > 0 && (
            <div style={{ width: '100%', display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 4 }}>
              {productResults.map(prod => (
                <button key={prod.id} type="button" className="btn" disabled={formLocked} onClick={() => { if (!formLocked) addProductSkus(prod); }}>
                  + {prod.productCode} {prod.name}（{prod.skus.length} 个规格）
                </button>
              ))}
              <button type="button" className="btn" disabled={formLocked} onClick={() => setProductResults([])}>收起候选</button>
            </div>
          )}
        </div>
      )}

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>序号</th>
              <th>款号 / 商品名称</th>
              <th>颜色 / 版型 / 尺码</th>
              <th>账面数量</th>
              <th>实盘数量</th>
              <th>盈亏差异</th>
              <th>行备注</th>
              {editable && <th>操作</th>}
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 ? (
              <tr><td colSpan={editable ? 8 : 7} style={{ textAlign: 'center', padding: 24 }}>请扫码或搜索商品添加盘点明细</td></tr>
            ) : lines.map((line, idx) => {
              const b = parseSignedInt(line.bookQuantity) ?? 0n;
              const c = parseSignedInt(line.countedQuantity);
              const diff = c === null ? null : c - b;
              return (
                <tr key={line.skuId}>
                  <td>{idx + 1}</td>
                  <td><strong>{line.productCode}</strong> {line.productName}</td>
                  <td>{line.colorName}{line.fitName ? ` · ${line.fitName}` : ''} · {line.sizeName}</td>
                  <td>{line.bookQuantity}</td>
                  <td>
                    {editable ? (
                      <input
                        className="input"
                        disabled={formLocked}
                        value={line.countedQuantity}
                        onChange={e => {
                          const val = e.target.value;
                          applyLines(prev => prev.map((x, i) => i === idx ? { ...x, countedQuantity: val } : x));
                          markDirty(true);
                        }}
                        style={{ width: 96, height: 30 }}
                      />
                    ) : line.countedQuantity}
                  </td>
                  <td style={{ color: diff !== null && diff > 0n ? '#009a29' : diff !== null && diff < 0n ? '#cb2634' : undefined, fontWeight: diff !== null && diff !== 0n ? 600 : 400 }}>
                    {diff === null ? '—' : diff > 0n ? `+${diff.toString()}` : diff.toString()}
                  </td>
                  <td>
                    {editable ? (
                      <input
                        className="input"
                        disabled={formLocked}
                        value={line.notes}
                        onChange={e => {
                          const val = e.target.value;
                          applyLines(prev => prev.map((x, i) => i === idx ? { ...x, notes: val } : x));
                          markDirty(true);
                        }}
                        placeholder="选填"
                        style={{ width: 150, height: 30 }}
                      />
                    ) : (line.notes || '—')}
                  </td>
                  {editable && (
                    <td>
                      <button type="button" className="btn" disabled={formLocked} onClick={() => { applyLines(prev => prev.filter((_, i) => i !== idx)); markDirty(true); }}>移除</button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <footer style={{ display: 'flex', gap: 20, marginTop: 12, fontSize: 13 }}>
        <span>共 <strong>{lines.length}</strong> 条规格</span>
        <span>账面合计 <strong>{totals.book.toString()}</strong></span>
        <span>实盘合计 <strong>{totals.counted.toString()}</strong></span>
        <span>盈亏合计 <strong style={{ color: totals.variance > 0n ? '#009a29' : totals.variance < 0n ? '#cb2634' : undefined }}>{totals.variance > 0n ? `+${totals.variance.toString()}` : totals.variance.toString()}</strong></span>
      </footer>

      {confirmAction === 'VOID' && detail && (
        <ConfirmDialog
          variant="transfer"
          tone="danger"
          title="确认作废盘点单"
          confirmLabel="确认作废"
          confirmDisabled={saving}
          onCancel={() => setConfirmAction(null)}
          onConfirm={() => void executeTransition('VOID')}
        >
          <p>作废后盘点单 {detail.header.number} 将无法恢复或再次审核过账。</p>
        </ConfirmDialog>
      )}
      {confirmAction === 'UNAPPROVE' && detail && (
        <ConfirmDialog
          variant="transfer"
          tone="danger"
          title="确认弃审盘点单"
          confirmLabel="确认弃审"
          confirmDisabled={saving}
          onCancel={() => setConfirmAction(null)}
          onConfirm={() => void executeTransition('UNAPPROVE')}
        >
          <p>弃审将冲销盘点单 {detail.header.number} 已产生的盘盈盘亏库存流水，并退回草稿状态。</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
