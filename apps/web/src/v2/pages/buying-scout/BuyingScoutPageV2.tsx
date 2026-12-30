import type { HttpQueryOptions } from '../../../transport/http-query.ts';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { V2RegisteredPageProps } from '../../app/registry.ts';
import { scoutApi, statuses, type Api, type Board, type Catalog, type Detail, type Item, type Photo, type Status, type Supplier } from './api.ts';
import './buying-scout.css';

const money = (v: number | null) => v === null ? '—' : '¥' + v;
const message = (e: unknown) => e instanceof Error ? e.message : '操作失败，请重试';
const statusKeys = Object.keys(statuses) as Status[];
const tags = ['翻领','圆领','中领','面料好','款特别','价格贵','起批高'];
const toggle = (list: string[], id: string) => list.includes(id) ? list.filter(v => v !== id) : [...list,id];

function Sheet({ title, close, children, busy, subtitle }: { title: string; subtitle?: string; close: () => void; children: ReactNode; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={ref} className="bs bs-sheet" aria-label={title} onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    onClick={e => { if (!busy && e.target === e.currentTarget) close(); }}>
    <div><header><div><strong>{title}</strong>{subtitle && <small>{subtitle}</small>}</div><button aria-label="关闭" disabled={busy} onClick={close}>×</button></header>
      {children}</div>
  </dialog>;
}
function Lightbox({ photos, start, close }: { photos: Photo[]; start: number; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [index,setIndex] = useState(start);
  const step = (delta: number) => setIndex(i => (i + delta + photos.length) % photos.length);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={ref} className="bs-lightbox" aria-label="查看大图"
    onCancel={e => { e.preventDefault(); e.stopPropagation(); close(); }}
    onClick={e => { if (e.target === e.currentTarget) close(); }}
    onKeyDown={e => {
      if (e.key === 'ArrowLeft') step(-1);
      if (e.key === 'ArrowRight') step(1);
    }}>
    <span aria-live="polite">{index+1} / {photos.length}</span>
    <button aria-label="关闭大图" onClick={close}>×</button>
    <img key={index} src={photos[index]!.originalUrl} alt={'款式原图 '+(index+1)}/>
    {photos.length > 1 && <>
      <button aria-label="上一张" onClick={() => step(-1)}>‹</button>
      <button aria-label="下一张" onClick={() => step(1)}>›</button>
    </>}
  </dialog>;
}

function Photos({ photos, remove, children, strip }: { photos: Photo[]; remove?: (p: Photo) => void; children?: ReactNode; strip?: boolean }) {
  const [large,setLarge] = useState<number>();
  if (strip && !photos.length) return null;
  return <>
    <div className={strip ? 'bs-gallery' : undefined}>
      {strip && <small>共 {photos.length} 张</small>}
      <div className={strip ? 'bs-strip bs-photos' : 'bs-grid bs-photos'}>
        {photos.map((p,i) => <div key={p.id}>
          <button onClick={() => setLarge(i)}><img loading="lazy" alt={'查看第'+(i+1)+'张大图'} src={p.thumbnailUrl}/></button>
          {remove && <button className="bs-x" aria-label="删除照片" onClick={() => remove(p)}>×</button>}
        </div>)}
        {children}
      </div>
    </div>
    {large !== undefined && <Lightbox photos={photos} start={large} close={() => setLarge(undefined)}/>}
  </>;
}
function ProductDetail({ data }: { data: Detail }) {
  return <>
    <Photos photos={data.photos} strip/>
    <div className="bs-metrics">{[['进价',money(data.purchasePrice)],['26销',data.sold],['现存',data.stock],['售罄率',data.sellThroughPct+'%']].map(([k,v]) =>
      <span key={k}>{k}<b>{v}</b></span>)}</div>
    {([['颜色',data.colors],['尺码',data.sizes.filter(r => r.sold !== 0 || r.stock !== 0)],['各厅表现',data.halls]] as const).map(([k,rows]) =>
      <table key={k}><thead><tr><th>{k}</th><th>2026 销量</th><th>{k === '各厅表现' ? '均成交价' : '现存'}</th></tr></thead>
        <tbody>{rows.map((r,i) => <tr key={i}><td>{r.name}</td><td>{r.sold}</td><td>{'stock' in r ? r.stock : money(r.avgDealPrice)}</td></tr>)}
          {!rows.length && <tr><td colSpan={3}>暂无记录</td></tr>}</tbody></table>)}
  </>;
}
const filters = {
  scope: { y26: '26年新款', y2526: '25+26近两年', all: '全部动销' },
  costBand: { all: '全部进价', lt50: '¥50以下', '50_79': '¥50–79', ge80: '¥80以上' },
  sort: { score: '真爆款', sold: '销量高', rate: '售罄高', cost_asc: '进价低', cost_desc: '进价高' },
};
const filterLabels = { scope:'年份', costBand:'进价带', sort:'排序' };
type Filter = keyof typeof filters;
const initial = { category:'short',scope:'y26',costBand:'all',sort:'score',collar:'',onlyWithImage:'0' };
function highlightCode(code: string, search: string) {
  if (!search) return code;
  const lower = code.toLowerCase(), needle = search.toLowerCase();
  const parts: ReactNode[] = [];
  let start = 0;
  for (let i = lower.indexOf(needle); i !== -1; i = lower.indexOf(needle, start)) {
    parts.push(code.slice(start,i), <mark className="bs-hit" key={i}>{code.slice(i,i+needle.length)}</mark>);
    start = i + needle.length;
  }
  return [...parts,code.slice(start)];
}
function CatalogTab({ api }: { api: Api }) {
  const [picker,setPicker] = useState<Filter>();
  const [q,setQ] = useState(initial);
  const [catalog,setCatalog] = useState<Catalog>();
  const [results,setResults] = useState<Catalog>();
  const [searchText,setSearchText] = useState('');
  const [debouncedSearch,setDebouncedSearch] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const activeSearch = debouncedSearch.trim();
  const data = activeSearch ? results : catalog;
  function clearSearch() {
    setSearchText('');
    setDebouncedSearch('');
  }
  function changeFilters(next: typeof initial) {
    clearSearch();
    setQ(next);
  }
  useEffect(() => {
    if (!searchText.trim()) return;
    const timer = setTimeout(() => setDebouncedSearch(searchText), 200);
    return () => clearTimeout(timer);
  }, [searchText]);
  const [selected,setSelected] = useState('');
  const [detail,setDetail] = useState<Detail>();
  const [error,setError] = useState('');
  const [loading,setLoading] = useState(true);
  const [detailError,setDetailError] = useState('');
  useEffect(() => {
    let active = true;
    setError('');
    setLoading(true);
    const setData = activeSearch ? setResults : setCatalog;
    api.catalog(activeSearch ? { ...q, search: activeSearch } : q)
      .then(d => { if (active) setData(d); }).catch(e => { if (active) setError(message(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  },[api,q,activeSearch]);
  useEffect(() => {
    if (!selected) return;
    let active = true;
    setDetailError('');
    setDetail(undefined);
    api.detail(selected).then(d => { if (active) setDetail(d); }).catch(e => { if (active) setDetailError(message(e)); });
    return () => { active = false; };
  },[api,selected]);
  const summary = catalog?.summary;
  return <>
    <div className="bs-row bs-head">
      <div className="bs-segment">{['short','long'].map((v,i) => <button key={v} aria-pressed={q.category===v}
        onClick={() => changeFilters({ ...initial,category:v,scope:i ? 'all':'y26' })}>{i ? '长袖' : '短袖'} T 恤</button>)}</div>
      {activeSearch ? <small>{loading ? '搜索中…' : error ? '搜索失败' : '找到 '+(data?.items.length ?? 0)+' 款'}</small> : summary && <small>{q.scope==='y26' ? '26新款 '+summary.y26Count : '共 '+summary.totalCount}款 · {summary.withImageCount}款有图</small>}
    </div>
    <section className="bs-panel">
      <div className="bs-search">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="6.7" cy="6.7" r="5"/><path d="m10.5 10.5 4 4" strokeLinecap="round"/>
        </svg>
        <input ref={searchInput} type="text" inputMode="text" autoComplete="off" autoCorrect="off" autoCapitalize="off"
          spellCheck={false} enterKeyHint="search" aria-label="搜货号" placeholder="搜货号（如后4位 2012 或前3位 002）"
          value={searchText} onChange={e => {
            setSearchText(e.target.value);
            if (!e.target.value.trim()) setDebouncedSearch('');
          }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/>
        {searchText && <button type="button" aria-label="清空搜索" onClick={clearSearch}>×</button>}
      </div>
      <div className={activeSearch ? 'bs-grid bs-dim' : 'bs-grid'}>{(Object.keys(filters) as Filter[]).map(k => {
        const options: Record<string,string> = filters[k];
        return <button key={k} aria-haspopup="dialog" aria-expanded={picker===k}
          onClick={() => setPicker(k)}>{k==='sort' && '排序：'}{options[q[k]]} ▾</button>;
      })}</div>
      {picker && <Sheet title={filterLabels[picker]} close={() => setPicker(undefined)}>
        <div className="bs-options">{Object.entries(filters[picker]).map(([value,label]) =>
          <button key={value} aria-pressed={q[picker]===value} onClick={() => {
            changeFilters({ ...q,[picker]:value,...(picker==='scope' ? { collar:'' } : {}) });
            setPicker(undefined);
          }}>{label}{q[picker]===value && <span>✓</span>}</button>)}</div>
      </Sheet>}
      <div className={activeSearch ? 'bs-row bs-dim' : 'bs-row'}><div className="bs-strip">{['',...(summary?.collars ?? [])].map(v =>
        <button key={v} aria-pressed={q.collar===v} onClick={() => changeFilters({ ...q,collar:v })}>{v || '全部'}</button>)}</div>
        <button role="switch" aria-checked={q.onlyWithImage==='1'} onClick={() => changeFilters({ ...q,onlyWithImage:q.onlyWithImage==='1'?'0':'1' })}>🖼️ 仅看有图</button>
      </div>
    </section>
    {error && !selected ? <button className="bs-error" onClick={() => setQ({ ...q })}>{error} · 重试</button> :
      loading ? <p>加载中…</p> : <div className="bs-list" onTouchStart={() => {
        if (document.activeElement === searchInput.current) searchInput.current?.blur();
      }}>
      {activeSearch && !!data?.items.length && <div className="bs-search-hint">全库找到 {data.items.length} 款（已暂忽略筛选）</div>}
      {data?.items.map(p => {
        const rate = p.sellThroughPct;
        return <button key={p.productId} onClick={() => { setDetail(undefined); setSelected(p.productId); }}>
          {p.thumbnailUrl ? <img loading="lazy" alt="" src={p.thumbnailUrl}/> : <span className="bs-none">{p.collar || '—'}<br/>无图</span>}
          <span><span className="bs-line"><b>{highlightCode(p.productCode,activeSearch)}</b>
            {activeSearch && p.categoryName && <small className="bs-cat">{p.categoryName.replace(/T恤$/, '')}</small>}
            {p.collar && <small className={p.collar==='翻领' ? 'bs-polo' : undefined}>{p.collar}</small>}
            <small>{p.year === null ? '—' : String(p.year).slice(-2)+'年'}</small>
            <strong>进{money(p.purchasePrice)}</strong></span>
            <span className="bs-line"><span>26销 <b>{p.sold}</b> · 均卖 {money(p.avgDealPrice)} · 存 {p.stock}</span>
              <em className={rate >= 45 ? 'bs-green' : rate >= 30 ? 'bs-amber' : 'bs-red'}>
                {rate < 30 && p.stock > 0 && '⚠ '}售罄 {rate}%</em></span></span>
        </button>;
      })}{!data?.items.length && (activeSearch ?
        <p>没找到含「{activeSearch}」的货号<br/><button type="button" onClick={clearSearch}>清空搜索</button></p> :
        <p>没有符合条件的款式</p>)}</div>}
    {selected && <Sheet title={detail?.productCode ?? '款式详情'}
      subtitle={detail ? [detail.name,detail.collar,detail.year].filter(Boolean).join(' · '): ""} close={() => setSelected('')}>
      {detailError || (detail ? <ProductDetail data={detail}/> : '加载中…')}
    </Sheet>}
  </>;
}

function Picker({ label, choose, disabled }: { label: string; choose: (files: File[]) => void; disabled?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  return <><button disabled={disabled} onClick={() => ref.current?.click()}>{label}</button>
    <input hidden type="file" ref={ref} multiple accept="image/*" onChange={e => {
      const files = Array.from(e.target.files ?? []);
      e.target.value = '';
      if (files.length) choose(files);
    }}/></>;
}
function SupplierChip({ supplier, select, active }: { supplier: Supplier; select: () => void; active: boolean }) {
  return <button aria-pressed={active} onClick={select}><i style={{ background:supplier.colorHex }}/>{supplier.name}</button>;
}
function StatusButtons({ value, change }: { value: string; change: (s: Status) => void }) {
  return <>{statusKeys.map(s => <button key={s} aria-pressed={s===value} onClick={() => change(s)}><span>{statuses[s].split(' ')[0]}</span> {statuses[s].split(' ')[1]}</button>)}</>;
}
function Preview({ file }: { file: File }) {
  const [src,setSrc] = useState('');
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  },[file]);
  return src ? <img src={src} alt="待上传"/> : null;
}
function price(text: string) {
  if (!text.trim()) return null;
  if (!/^\d+(\.\d{0,2})?$/.test(text.trim()) || Number(text) > 9999999999.99) throw Error('请输入非负进价，最多两位小数');
  return Number(text);
}
const draft = (name: string) => ({ name, files: [] as File[], status:'WAIT' as Status, cost:'', note:'', tags:[] as string[] });
type Panel = 'new' | 'suppliers' | 'move' | 'album' | 'compare' | 'price' | '';
function BoardTab({ api, busy, setBusy }: { api: Api; busy: boolean; setBusy: (v: boolean) => void }) {
  const version = useRef(0);
  const [board,setBoard] = useState<Board>({ suppliers:[],items:[] });
  const [current,setCurrent] = useState('');
  const [name,setName] = useState('');
  const [search,setSearch] = useState('');
  const [status,setStatus] = useState('');
  const [sort,setSort] = useState(false);
  const [selected,setSelected] = useState<string[]>([]);
  const [panel,setPanel] = useState<Panel>('');
  const [deletion,setDeletion] = useState<Photo | 'item'>();
  const [editing,setEditing] = useState('');
  const [cost,setCost] = useState('');
  const [form,setForm] = useState(draft(''));
  const [error,setError] = useState('');
  const { suppliers,items } = board;
  const shops = new Map(suppliers.map(s => [s.id,s]));
  const shop = shops.get(current);
  const item = items.find(i => i.id === editing);
  const visible = items.filter(i => (!current || i.supplierId === current) && (!status || i.status === status));
  if (sort) visible.sort((a,b) => (a.purchasePrice ?? Infinity) - (b.purchasePrice ?? Infinity));
  useEffect(() => {
    const request = ++version.current;
    api.board().then(b => { if (request === version.current) setBoard(b); })
      .catch(e => { if (request === version.current) setError(message(e)); });
    return () => { version.current++; };
  },[api]);
  function open(next: Panel, id = '') {
    setDeletion(undefined); setEditing(id); setPanel(next); setSearch(''); setError('');
  }
  async function run(work: () => Promise<unknown>) {
    if (busy) return;
    version.current++;
    setBusy(true); setError('');
    try { await work(); }
    catch (e) { setError(message(e)); }
    finally {
      try { setBoard(await api.board()); }
      catch (e) { setError(old => old || message(e)); }
      setBusy(false);
    }
  }
  function select(s: Supplier) {
    if (panel === 'move' && item) {
      void run(async () => {
        await api.patch(item.id,{ supplierId:s.id });
        if (current) setCurrent(s.id);
        open('');
      });
    } else { setCurrent(s.id); open(''); }
  }
  async function importPhotos(files: File[]) {
    if (!shop) return;
    const failed: string[] = [];
    for (const f of files) {
      try {
        const blob = await api.prepare(f);
        const created = await api.create({ supplierId:shop.id });
        try { await api.upload(created.id,blob); }
        catch (e) { await api.remove('items',created.id); throw e; }
      } catch (e) { failed.push(f.name+' '+message(e)); }
    }
    setStatus('');
    if (failed.length) throw Error('未导入 '+failed.length+' 张 · '+failed.join('，'));
  }
  function save(next: boolean) {
    void run(async () => {
      const supplierName = form.name.trim();
      if (!supplierName) throw Error('请填写归属档口');
      const purchasePrice = price(form.cost);
      const photos = [];
      for (const file of form.files) photos.push(await api.prepare(file));
      const created = await api.create({ supplierName,purchasePrice,note:form.note,tags:form.tags,status:form.status });
      setCurrent(created.supplierId); setStatus(''); setSort(false);
      setForm(draft(supplierName));
      open(next ? 'new' : '');
      for (let i=0;i<photos.length;i++) {
        try { await api.upload(created.id,photos[i]!); }
        catch (e) {
          open('album',created.id);
          throw Error('款卡已保存，已上传 '+i+' 张，请补图。'+message(e));
        }
      }
    });
  }
  function compare(id: string) {
    const ids = toggle(selected,id);
    if (ids.length > 2) { setError('已选两款，请先取消一款'); return; }
    setSelected(ids);
    if (ids.length === 2) open('compare');
  }
  const alert = error && <div className="bs-error" role="alert">{error}</div>;
  return <>
    <fieldset disabled={busy}>
      <form className="bs-row bs-add" onSubmit={e => {
        e.preventDefault();
        if (name.trim()) void run(async () => { select(await api.supplier(name.trim())); setName(''); });
      }}>
        <input placeholder="输入档口名，回车切换" maxLength={80} value={name} onChange={e => setName(e.target.value)}/>
        <button className="bs-dark">+ 新档口</button>
      </form>
      <div className="bs-row"><div className="bs-strip">
        <button aria-pressed={!current} onClick={() => setCurrent('')}>全部 ({items.length})</button>
        {suppliers.slice(0,4).map(s => <SupplierChip key={s.id} supplier={s} active={s.id===current} select={() => select(s)}/>)}
      </div><button onClick={() => open('suppliers')}>全部 {suppliers.length} 家 ▾</button></div>
      <div className="bs-actions bs-capture">
        <button className="bs-primary" onClick={() => { setForm(draft(shop?.name ?? '')); open('new'); }}>📷 拍一款（最多9张）</button>
        <Picker label="📥 导相册进这家" choose={files => {
          if (!shop) { setError('请先选择档口'); return; }
          void run(() => importPhotos(files));
        }} disabled={!shop}/>
      </div>
      <div className="bs-row bs-filter"><div className="bs-strip">
        <button aria-pressed={!status} onClick={() => setStatus('')}>全部</button>
        <StatusButtons value={status} change={setStatus}/>
      </div>
        <button aria-pressed={sort} onClick={() => setSort(!sort)}>进价↑</button>
        <button onClick={() => selected.length===2 ? open('compare') : setError('请勾选两款对比进价')}>对比 {selected.length}/2</button>
      </div>
      {!panel && alert}
      {busy && !panel && <p role="status">处理中…</p>}
      <div className="bs-wall">{visible.map(i => {
        const s = shops.get(i.supplierId)!;
        return <article key={i.id} style={{ borderTopColor:s.colorHex }}>
          <div className="bs-cover">
            <button aria-label={'查看'+s.name+'相册'} onClick={() => open('album',i.id)}>
              {i.photos[0] ? <img loading="lazy" src={i.photos[0].thumbnailUrl} alt="款式"/> : '＋ 补图'}
            </button>
            <small data-status={i.status}>{statuses[i.status]}</small>
            <input aria-label={'对比'+s.name+'款式'} type="checkbox" checked={selected.includes(i.id)} onChange={() => compare(i.id)}/>
            <button style={{ background:s.colorHex }} onClick={() => open('move',i.id)}>{s.name} ▾</button>
            <span>{i.photos.length}图</span>
          </div>
          <button className="bs-cost" onClick={() => { setCost(i.purchasePrice?.toString() ?? ''); open('price',i.id); }}>
            {i.purchasePrice===null ? '填进价' : money(i.purchasePrice)} <small>✎</small>
          </button>
          {(i.tags.length>0 || i.note) && <p>{[...i.tags,i.note].join(' ')}</p>}
          <div className="bs-status"><StatusButtons value={i.status} change={v => void run(() => api.patch(i.id,{ status:v }))}/></div>
        </article>;
      })}</div>
      {!visible.length && !busy && <p>{items.length ? '暂无符合条件的款卡' : '暂无拍款记录，直接点上方「拍一款」或先输档口名开始'}</p>}
    </fieldset>
    {panel && <Sheet title={({ new:'拍一款',suppliers:'全部档口',move:'换归属档口',album:'款式相册',compare:'对比进价',price:'修改进价' })[panel]}
      busy={busy} close={() => open('')}>
      <fieldset disabled={busy}>
        {(panel==='suppliers' || panel==='move') && <>
          {!suppliers.length && <p>还没有档口，先在顶部输入档口名新增</p>}
          {!!suppliers.length && <input type="search" placeholder="搜索档口" value={search} onChange={e => setSearch(e.target.value)}/>}
          <div className="bs-wall">{suppliers.filter(s => s.name.toLowerCase().includes(search.trim().toLowerCase())).map(s =>
            <SupplierChip key={s.id} supplier={s} select={() => select(s)} active={s.id===(item?.supplierId ?? current)}/>)}</div>
        </>}
        {panel==='new' && <>
          <label>归属档口<input placeholder="输入档口名" maxLength={80} value={form.name} onChange={e => setForm({ ...form,name:e.target.value })}/></label>
          <div className={form.files.length ? "bs-grid bs-photos" : "bs-empty-photos"}>{form.files.map((f,i) =>
            <div key={i}><Preview file={f}/><button className="bs-x" aria-label="移除照片" onClick={() =>
              setForm({ ...form,files:form.files.filter((_,n) => n!==i) })}>×</button></div>)}
            {form.files.length<9 && <Picker label={form.files.length ? '+ 补拍' : '📸 点击拍照或选图（最多 9 张）'} choose={files => {
              const all = [...form.files,...files];
              setError(all.length > 9 ? '最多9张，已保留前9张' : '');
              setForm({ ...form,files:all.slice(0,9) });
            }}/>}
          </div>
          <label>进价<span className="bs-price">¥<input inputMode="decimal" value={form.cost} onChange={e => setForm({ ...form,cost:e.target.value })}/></span></label>
          <label>备注<textarea rows={2} value={form.note} onChange={e => setForm({ ...form,note:e.target.value })}/></label>
          决策状态<div className="bs-actions bs-states"><StatusButtons value={form.status} change={v => setForm({ ...form,status:v })}/></div>
          速记小标<div className="bs-tags">{tags.map(v => <button key={v} aria-pressed={form.tags.includes(v)}
            onClick={() => setForm({ ...form,tags:toggle(form.tags,v) })}>{v}</button>)}</div>
          <div className="bs-actions"><button onClick={() => save(false)}>保存关闭</button>
            <button className="bs-primary" onClick={() => save(true)}>保存并拍下一款 →</button></div>
        </>}
        {panel==='album' && item && <>
          <Photos photos={item.photos} remove={setDeletion}>
            {item.photos.length<9 && <Picker label={'＋ 补图 '+item.photos.length+'/9'} choose={files => void run(async () => {
              if (files.length+item.photos.length>9) throw Error('还可补 '+(9-item.photos.length)+' 张');
              for (const f of files) await api.upload(item.id,await api.prepare(f));
            })}/>}
          </Photos>
          {deletion ? <>
            <p>{deletion==='item' ? '确认删除整款及全部照片？' : '确认删除第 '+(item.photos.findIndex(p => p.id===deletion.id)+1)+' 张照片？'}</p>
            <div className="bs-actions">
              <button onClick={() => setDeletion(undefined)}>取消</button>
              <button className="bs-red" onClick={() => void run(async () => {
                if (deletion==='item') {
                  await api.remove('items',item.id);
                  setSelected(selected.filter(id => id!==item.id));
                  open('');
                } else {
                  await api.remove('photos',deletion.id);
                  setDeletion(undefined);
                }
              })}>确认删除</button>
            </div>
          </> : <button className="bs-red" onClick={() => setDeletion('item')}>删除整款</button>}
        </>}
        {panel==='price' && item && <form className="bs-row" onSubmit={e => {
          e.preventDefault();
          void run(async () => { await api.patch(item.id,{ purchasePrice:price(cost) }); open(''); });
        }}><input inputMode="decimal" placeholder="¥" value={cost} onChange={e => setCost(e.target.value)}/><button className="bs-primary">保存</button></form>}
        {panel==='compare' && <div className="bs-wall">{items.filter(i => selected.includes(i.id)).map(i =>
          <article key={i.id} style={{ borderTopColor:shops.get(i.supplierId)?.colorHex }}>
            {i.photos[0] && <img src={i.photos[0].originalUrl} alt="对比款式"/>}
            <p>{shops.get(i.supplierId)?.name}</p><strong className="bs-cost">{money(i.purchasePrice)}</strong>
            <p>{i.tags.join(' ')} {i.note}</p>
          </article>)}</div>}
      </fieldset>
      {busy && <p role="status">保存中…</p>}{alert}
    </Sheet>}
  </>;
}

type MobileProps = { publicToken: string; session: { http: HttpQueryOptions }; active?: boolean };
export function BuyingScoutPageV2(props: V2RegisteredPageProps | MobileProps) {
  const { session, active } = props;
  const token = 'publicToken' in props ? props.publicToken : undefined;
  const api = useMemo(() => scoutApi(session.http, token),[session.http, token]);
  const [copyState,setCopyState] = useState('');
  async function copyLink() {
    try {
      const { path } = await api.publicLink();
      await navigator.clipboard.writeText(new URL(path,location.origin).href);
      setCopyState('已复制');
    } catch { setCopyState('复制失败，请重试'); }
    setTimeout(() => setCopyState(''),2500);
  }
  const [outside,setOutside] = useState(false);
  const [busy,setBusy] = useState(false);
  const [visited,setVisited] = useState(false);
  if (active === false) return null;
  return <div className="bs bs-page">
    {!token && <button className="bs-copy" onClick={() => void copyLink()}>{copyState || '复制免登录链接'}</button>}
    <main hidden={outside}><div className="bs-body"><CatalogTab api={api}/></div></main>
    <main hidden={!outside}><div className="bs-body">
      {visited && <BoardTab api={api} busy={busy} setBusy={setBusy}/>}
    </div></main>
    <nav><button disabled={busy} aria-pressed={!outside} onClick={() => setOutside(false)}>📊 查自家底</button>
      <button disabled={busy} aria-pressed={outside} onClick={() => { setVisited(true); setOutside(true); }}>📷 记外面货</button></nav>
  </div>;
}
