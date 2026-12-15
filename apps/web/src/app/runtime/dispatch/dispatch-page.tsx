import { useCallback, useEffect, useRef, useState } from 'react';
import type { AnalysisMeta, AnalysisRole, Period } from '../../../../../../packages/application/src/merchandise-analysis-contracts.ts';
import { Pagination } from '../common/ui/pagination.tsx';
import type { Filters } from '../../../dispatch/api.ts';
import { RankingTable } from './ranking-table.tsx';
import { ProductDrawer } from './product-drawer.tsx';
import { money, useRead, type Source } from './shared.tsx';

const defaults: Filters = {
  hallId: null, seasonIds: [], period: '90d', startDate: '', endDate: '', keyword: '',
  role: 'best', catGroup: 'all', sortCol: '', page: 1, pageSize: 50,
};
const roles: Record<AnalysisRole, string> = { best: '畅销款', profit: '利润款', shortage: '缺货款', overstock: '压货款' };
const presets: Record<Exclude<Period, 'custom'>, string> = {
  '7d': '近 7 天', '14d': '近 14 天', '30d': '近 30 天', '90d': '近 90 天', this_month: '本月', last_month: '上月',
};
type Change = (patch: Partial<Filters>) => void;

function FilterBar({ meta, f, change, draft, edit }: {
  meta: AnalysisMeta; f: Filters; change: Change; draft: string; edit: (value: string) => void;
}) {
  const [popup, open] = useState('');
  const [search, find] = useState('');
  const [start, setStart] = useState(''), [end, setEnd] = useState('');
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!popup) return;
    const outside = (e: Event) => { if (!bar.current?.contains(e.target as Node)) open(''); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') open(''); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [popup]);
  const apply = (patch: Partial<Filters>) => { open(''); change(patch); };
  const chooseHall = (hallId: string | null) => {
    if (f.keyword) edit('');
    apply({ hallId, keyword: '', sortCol: '' });
  };
  const toggle = (name: string) => { find(''); open(popup === name ? '' : name); };
  const hall = meta.halls.find(h => h.hallId === f.hallId);
  const seasons = meta.seasons.filter(s => f.seasonIds.includes(s.id));
  const pick = (id: string) => change({ seasonIds: f.seasonIds.includes(id)
    ? f.seasonIds.filter(v => v !== id) : [...f.seasonIds, id] });
  const pending = draft.trim() !== f.keyword;
  const period = f.period === 'custom' ? f.startDate + ' 至 ' + f.endDate : presets[f.period];
  return <>
    <div className="ma-title"><h1>货品分析</h1>
      {hall && !f.keyword && <button className="ma-hall" onClick={() => chooseHall(null)}>{hall.hallName}　×</button>}
    </div>
    <div className="ma-filters" ref={bar}>
      <div className="ma-field"><span>营业厅</span>
        <button className="ma-control" aria-label="营业厅" aria-expanded={popup === 'hall'} onClick={() => toggle('hall')}>
          {f.keyword ? '全部营业厅' : hall?.hallName ?? '全部营业厅'}</button>
        {popup === 'hall' && <div className="ma-pop">
          <input autoFocus aria-label="搜索营业厅" placeholder="搜索营业厅或片区" value={search} onChange={e => find(e.target.value)} />
          <div className="ma-options">
            <button aria-pressed={!hall} onClick={() => chooseHall(null)}>全部营业厅</button>
            {meta.halls.filter(h => (h.hallName + h.city).toLowerCase().includes(search.trim().toLowerCase())).map(h =>
              <button key={h.hallId} aria-pressed={h.hallId === f.hallId} onClick={() => chooseHall(h.hallId)}>
                {h.hallName}<small>{h.city || '—'}</small></button>)}
          </div>
        </div>}
      </div>
      <div className="ma-field"><span>季节</span>
        <div className="ma-seasons">
          <button className="ma-control" aria-label="季节" disabled={!!f.keyword} aria-expanded={popup === 'season'}
            onClick={() => toggle('season')}>{f.keyword || !seasons.length ? '全部季节' : ''}</button>
          {!f.keyword && seasons.length > 0 && <><div className="ma-chips">{seasons.map(s =>
            <button key={s.id} aria-label={'移除' + s.name} onClick={() => pick(s.id)}>{s.name} ×</button>)}</div>
            <button className="ma-clear" aria-label="清空季节" onClick={() => change({ seasonIds: [] })}>×</button></>}
        </div>
        {popup === 'season' && <div className="ma-pop ma-options">
          <button onClick={() => apply({ seasonIds: meta.seasons.map(s => s.id) })}>全选四季</button>
          {meta.seasons.map(s => <button key={s.id} aria-pressed={f.seasonIds.includes(s.id)} onClick={() => pick(s.id)}>
            {s.name} {f.seasonIds.includes(s.id) && '✓'}</button>)}
        </div>}
      </div>
      <div className="ma-field"><span>统计周期</span>
        <button className="ma-control" aria-label="统计周期" title={period} aria-expanded={popup === 'period'}
          onClick={() => { setStart(f.startDate); setEnd(f.endDate); toggle('period'); }}>{period}</button>
        {popup === 'period' && <div className="ma-pop ma-period">
          <div className="ma-presets">{(Object.keys(presets) as (keyof typeof presets)[]).map(key =>
            <button key={key} aria-pressed={key === f.period} onClick={() => apply({ period: key, startDate: '', endDate: '' })}>{presets[key]}</button>)}</div>
          自选日期
          <div className="ma-dates"><input aria-label="开始日期" type="date" value={start} onChange={e => setStart(e.target.value)} />
            至<input aria-label="结束日期" type="date" value={end} onChange={e => setEnd(e.target.value)} /></div>
          <button className="btn primary" disabled={!start || !end}
            onClick={() => apply({ period: 'custom', startDate: start < end ? start : end, endDate: start < end ? end : start })}>应用日期</button>
        </div>}
      </div>
      <div className="ma-field"><label htmlFor="ma-code">款号{pending && <span>点查询生效</span>}</label>
        <input id="ma-code" value={draft} data-pending={pending} onFocus={() => open('')}
          placeholder="搜款号或尾号（如 33001 / 98802）" onChange={e => edit(e.target.value)} />
        {draft && <button className="ma-clear" aria-label="清空款号" onClick={() => edit('')}>×</button>}
      </div>
      <div className="ma-line"><button className="btn primary" onClick={() => apply({ keyword: draft.trim(), sortCol: '' })}>查询</button>
        <button className="btn" onClick={() => { edit(''); apply(defaults); }}>重置</button></div>
    </div>
  </>;
}

export function DispatchReferencePage(source: Source) {
  const [f, setFilters] = useState(defaults);
  const [draft, edit] = useState('');
  const [product, show] = useState('');
  const meta = useRead(source, source.client.getAnalysisMeta);
  const list = useRead(source, useCallback((signal: AbortSignal) => source.client.queryAnalysisList(f, signal), [source.client, f]));
  const data = list.data, summary = data?.summary;
  const change: Change = patch => setFilters(prev => ({ ...prev, page: 1, ...patch }));
  const exit = () => { edit(''); change({ keyword: '', sortCol: '' }); };
  if (!meta.data) return meta.notice;
  const profit = meta.data.canViewProfit && (data?.canViewProfit ?? true);
  return <>
    <FilterBar meta={meta.data} f={f} change={change} draft={draft} edit={edit} />
    <div className="ma-tabs">
      {(Object.keys(roles) as AnalysisRole[]).filter(key => key !== 'profit' || profit).map(key =>
        <button key={key} aria-pressed={!f.keyword && f.role === key} onClick={() => {
          if (f.keyword) edit('');
          change({ role: key, keyword: '', sortCol: '', catGroup: 'all' });
        }}>{roles[key]}<span>{data?.roleCounts[key] ?? '—'}</span></button>)}
      <div className="ma-summary">
        {f.keyword ? <><span title={f.keyword}>搜索 "{f.keyword}"</span>命中 {data?.total ?? '—'} 款
          <button className="ma-link" onClick={exit}>退出搜索</button></> : summary && (f.role === 'overstock'
          ? <>占压成本 <b>{money(summary.totalTiedCapital)}</b> 积压现货 <b>{summary.totalOverstockQty ?? '—'} 件</b></>
          : <>销量 <b>{summary.totalSold} 件</b>{profit && <>毛利 <b>{money(summary.totalMargin)}</b></>}</>)}
      </div>
    </div>
    <div className="ma-cats">{meta.data.categoryGroups.map(g =>
      <button key={g.key} disabled={!!f.keyword} aria-pressed={g.key === (f.keyword ? 'all' : f.catGroup)}
        onClick={() => change({ catGroup: g.key })}>{g.name} <small>{data?.catGroupCounts[g.key] ?? '—'}</small></button>)}</div>
    {data ? <RankingTable f={f} data={data} profit={profit} show={show} sort={sortCol => change({ sortCol })} /> : list.notice}
    <div className="ma-foot">
      <Pagination page={f.page} size={f.pageSize} total={data?.total ?? null} busy={!data} pageSizes={[20, 50, 100]}
        change={page => change({ page })} sizeChange={pageSize => change({ pageSize: pageSize as Filters['pageSize'] })}
        summary={summary && <>总仓现货 <b>{summary.totalWhStock ?? '—'}</b> 件　{data?.mode === 'STORE' ? '本店' : '营业厅'}现货 <b>{summary.totalStoreStock ?? '—'}</b> 件</>} />
    </div>
    {product && <ProductDrawer source={source} f={f} id={product} profit={profit} close={() => show('')} />}
  </>;
}
