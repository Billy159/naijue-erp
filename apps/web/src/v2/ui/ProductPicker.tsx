import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Spin, Trigger } from '@arco-design/web-react';
import { computeProductTagCount } from './product-tag-layout.ts';
import { popupAlign } from './tokens.ts';

export type ProductPhotoRole = 'MAIN' | 'WHITE_BACKGROUND' | 'HANG_TAG' | 'DETAIL';
export interface ProductPhotoItem {
  url: string;
  label?: string;
  filename?: string;
}
export interface ProductPhotoGroup {
  role: ProductPhotoRole;
  label: string;
  photos: ProductPhotoItem[];
}
export interface ProductChoice {
  id: string; styleCode: string; name: string; systemCode: string;
  category?: string; retailPrice?: string; colors?: string[]; season?: string; fit?: string;
  supplier?: string; unit?: string; disabled?: boolean; photos?: string[]; photoGroups?: ProductPhotoGroup[]; attributes?: Record<string,string>;
}
export interface UiProductSearchPageResult {
  readonly ids: readonly string[];
  readonly hasMore: boolean;
  readonly total?: number;
}
export interface UiProductBatchResolveResult {
  readonly matchedIds: readonly string[];
  readonly unmatchedCodes?: readonly string[];
}
export interface UiProductPickerProps {
  id?: string; products: readonly ProductChoice[]; value: string[];
  onChange: (ids: string[]) => void;
  historyKey: string;
  mode?: 'multiple' | 'single';
  variant?: 'default' | 'inline';
  placeholder?: string;
  disabled?: boolean;
  allowDisabledSelection?: boolean;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  searchIds?: (term: string, signal: AbortSignal) => Promise<readonly string[]>;
  searchPage?: (term: string, page: number, signal: AbortSignal) => Promise<UiProductSearchPageResult>;
  resolveBatchCodes?: (codes: readonly string[], signal: AbortSignal) => Promise<readonly string[] | UiProductBatchResolveResult>;
  readDetail?: (id: string, signal: AbortSignal) => Promise<ProductChoice>;
}
const PHOTO_ROLE_ORDER: readonly ProductPhotoRole[] = ['MAIN', 'WHITE_BACKGROUND', 'HANG_TAG', 'DETAIL'];
const PHOTO_ROLE_LABELS: Record<ProductPhotoRole, string> = {
  MAIN: '主图',
  WHITE_BACKGROUND: '白底图',
  HANG_TAG: '吊牌图',
  DETAIL: '详情图',
};

export interface UiProductPhotosProps {
  photos?: string[];
  groups?: ProductPhotoGroup[];
  styleCode?: string;
  zoomPosition?: 'left' | 'right';
  onDownloadAll?: (items: { url: string; filename: string; role: ProductPhotoRole }[]) => void;
}
export function UiProductPhotos({photos, groups, styleCode, zoomPosition = 'right', onDownloadAll}: UiProductPhotosProps) {
  const [zoom,setZoom] = useState<{url: string; label?: string} | null>(null);
  const [broken,setBroken] = useState<string[]>([]);
  const [downloadedCount, setDownloadedCount] = useState<number | null>(null);

  const orderedGroups = groups
    ? PHOTO_ROLE_ORDER
        .map(role => {
          const found = groups.find(g => g.role === role);
          return found && found.photos.length > 0 ? { ...found, label: found.label || PHOTO_ROLE_LABELS[role] } : null;
        })
        .filter((g): g is ProductPhotoGroup => g !== null)
    : null;

  const flatPhotos = photos ?? [];
  const totalCount = orderedGroups ? orderedGroups.reduce((s, g) => s + g.photos.length, 0) : flatPhotos.length;
  if (!totalCount) return null;

  const handleDownloadAll = () => {
    if (!orderedGroups) return;
    const allItems = orderedGroups.flatMap(g =>
      g.photos.map((p, idx) => ({
        url: p.url,
        role: g.role,
        filename: p.filename || `${styleCode || 'product'}_${g.label}_${idx + 1}.jpg`,
      }))
    );
    if (onDownloadAll) {
      onDownloadAll(allItems);
    } else {
      allItems.forEach((item, idx) => {
        window.setTimeout(() => {
          const a = document.createElement('a');
          a.href = item.url;
          a.download = item.filename;
          a.rel = 'noopener';
          document.body.appendChild(a);
          a.click();
          a.remove();
        }, idx * 80);
      });
    }
    setDownloadedCount(allItems.length);
    window.setTimeout(() => setDownloadedCount(null), 2200);
  };

  const renderTile = (src: string, key: string, alt: string) =>
    broken.includes(src)
      ? <button key={key} type="button" className="nj-photo-retry" title="图片读取失败，点击重试" onClick={()=>setBroken(prev=>prev.filter(x=>x!==src))}>重试</button>
      : <button key={key} type="button" className="nj-photo" title={alt} onMouseEnter={()=>setZoom({url: src, label: alt})} onFocus={()=>setZoom({url: src, label: alt})} onBlur={()=>setZoom(null)}>
          <img src={src} alt={alt} onError={()=>{setZoom(null);setBroken(prev=>[...prev,src]);}}/>
        </button>;

  return <Trigger trigger="hover" position={zoomPosition} popupAlign={{right:8,left:8}} duration={0}
    popupVisible={!!zoom} popupHoverStay={false}
    popup={()=> <div className="nj-photo-zoom-wrap"><img className="nj-photo-zoom" src={zoom?.url || undefined} alt={zoom?.label || '商品图片放大图'} width={260} height={260}/>{zoom?.label ? <span className="nj-photo-zoom-cap">{zoom.label}</span> : null}</div>}>
    {orderedGroups ? (
      <div className="nj-photo-groups" onMouseLeave={()=>setZoom(null)}>
        <div className="nj-photo-groups-head">
          <span className="nj-photo-groups-title">精修图片 <em>{totalCount} 张</em></span>
          <button type="button" className="nj-photo-download-btn" onClick={handleDownloadAll}>
            {downloadedCount ? `已开始下载 ${downloadedCount} 张` : '全部下载'}
          </button>
        </div>
        {orderedGroups.map(group => (
          <div key={group.role} className="nj-photo-group-row">
            <span className="nj-photo-group-label">{group.label}</span>
            <div className="nj-photos">
              {group.photos.map((p, i) => renderTile(p.url, `${group.role}-${i}-${p.url.slice(-12)}`, p.label || `${group.label} ${i + 1}`))}
            </div>
          </div>
        ))}
      </div>
    ) : (
      <div className="nj-photos" onMouseLeave={()=>setZoom(null)}>
        {flatPhotos.map((src,i)=>renderTile(src, `${i}-${src.slice(-12)}`, '商品图片 '+(i+1)))}
      </div>
    )}
  </Trigger>;
}
function ProductInfo({item,read,cache}:{item:ProductChoice;read:UiProductPickerProps['readDetail'];cache?:React.MutableRefObject<Map<string,ProductChoice>>}) {
  const cached = cache?.current.get(item.id);
  const preloaded = item.category !== undefined || item.colors !== undefined || item.retailPrice !== undefined;
  const [data,setData] = useState<ProductChoice | undefined>(cached ?? (preloaded ? item : undefined));
  const [error,setError] = useState(false);
  const [retry,setRetry] = useState(0);
  useEffect(()=>{
    if (!read) return;
    const hit = cache?.current.get(item.id);
    if (hit && retry === 0) { setData(hit); setError(false); return; }
    const task = new AbortController();
    if (!preloaded) setData(undefined);
    else setData(item);
    setError(false);
    const delay = retry > 0 || preloaded ? 0 : 60;
    const timer = window.setTimeout(()=>{
      read(item.id,task.signal).then(d=>{
        if(task.signal.aborted)return;
        if(cache){
          if(cache.current.size>=120){const firstKey=cache.current.keys().next().value;if(firstKey)cache.current.delete(firstKey);}
          cache.current.set(item.id,d);
        }
        setData(d);
      },()=>{if(!task.signal.aborted && !preloaded)setError(true);});
    }, delay);
    return ()=>{window.clearTimeout(timer);task.abort();};
  },[item,preloaded,read,retry,cache]);
  if(error) return <aside>资料读取失败 <button onClick={()=>setRetry(retry+1)}>重试</button></aside>;
  if(read && !data) return <aside>正在读取商品资料…</aside>;
  const d=data??item;
  const groupPhotoCount = d.photoGroups?.reduce((sum,g)=>sum+g.photos.length,0) ?? 0;
  const photoCount = groupPhotoCount || (d.photos?.length ?? 0);
  const fields: Record<string, string | undefined> = {
    款号:d.styleCode,
    商品名称:d.name,
    系统货号:d.systemCode,
    商品分类:d.category,
    颜色:d.colors?.join('、'),
    季节:d.season,
    版型:d.fit,
    ...('supplier' in d ? {供应商:d.supplier} : {}),
    ...d.attributes,
    零售价:d.retailPrice,
  };
  return <aside aria-label="商品资料"><header><b>商品资料</b><span>{photoCount ? photoCount+' 张精修图' : '暂无精修图'}</span></header>
    {groupPhotoCount > 0 ? <UiProductPhotos groups={d.photoGroups!} styleCode={d.styleCode} zoomPosition="right"/> : !!d.photos?.length && <UiProductPhotos photos={d.photos} zoomPosition="right"/>}
    <dl className={photoCount ? "with-photos" : undefined}>{Object.entries(fields).map(([key,val])=><div key={key}><dt>{key}</dt><dd>{val || '未提供'}</dd></div>)}</dl>
  </aside>;
}
export interface UiProductInfoProps { item:ProductChoice; read?:UiProductPickerProps['readDetail'] }
export function UiProductInfo({item,read}:UiProductInfoProps){
  return <div className="nj-products" style={{width:'fit-content'}}><ProductInfo key={item.id} item={item} read={read}/></div>;
}
function memory(key:string):string[] {
  try {
    const saved=JSON.parse(localStorage.getItem(key)||'[]');
    if(Array.isArray(saved)) return saved.filter(x=>typeof x==='string').slice(0,15);
  } catch {}
  return [];
}
export function UiProductPicker({
  id,
  products,
  value,
  onChange,
  historyKey:baseKey,
  mode='multiple',
  variant='default',
  placeholder,
  disabled=false,
  allowDisabledSelection=false,
  inputRef,
  searchIds,
  searchPage,
  resolveBatchCodes,
  readDetail,
}: UiProductPickerProps) {
  const isSingle = mode === 'single';
  const isInline = variant === 'inline';
  const historyKey=baseKey+':keywords';
  const listId=React.useId();
  const [open,setOpen]=useState(false);
  const [term,setTerm]=useState('');
  const [history,save]=useState(()=>memory(historyKey));
  const [tab,setTab]=useState<'history'|'selected'|'batch'>('history');
  const [batchText,setBatchText]=useState('');
  const [batchLoading,setBatchLoading]=useState<{count:number;fromBatchTab:boolean}|null>(null);
  const [batchReport,setBatchReport]=useState<{matched:number;unmatched:readonly string[];copied?:boolean}|null>(null);
  const [inlineHint,setInlineHint]=useState('');
  const hintTimer=useRef<number | null>(null);
  const flashInlineHint=(msg:string)=>{
    if(hintTimer.current!==null)window.clearTimeout(hintTimer.current);
    setInlineHint(msg);
    if(msg)hintTimer.current=window.setTimeout(()=>{hintTimer.current=null;setInlineHint('');},2400);
  };
  useEffect(()=>()=>{if(hintTimer.current!==null)window.clearTimeout(hintTimer.current);},[]);
  const [index,setIndex]=useState(0);
  const detailCache=useRef<Map<string,ProductChoice>>(new Map());
  const detailCacheScope=useRef({readDetail,historyKey});
  if(detailCacheScope.current.readDetail!==readDetail || detailCacheScope.current.historyKey!==historyKey){
    detailCache.current.clear();
    detailCacheScope.current={readDetail,historyKey};
  }
  function move(i:number){
    setIndex(i);
  }
  const [page,show]=useState(20);
  const [note,tell]=useState('');
  const localInput=useRef<HTMLInputElement>(null);
  const input=inputRef ?? localInput;
  const boxRef=useRef<HTMLDivElement>(null);
  const [boxWidth,setBoxWidth]=useState(360);
  const scroll=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(isSingle && !isInline)return;
    const el=boxRef.current;
    if(!el)return;
    const measure=()=>{const w=el.getBoundingClientRect().width;if(w>0)setBoxWidth(w);};
    measure();
    if(typeof ResizeObserver==='undefined')return;
    const ro=new ResizeObserver(measure);
    ro.observe(el);
    return ()=>ro.disconnect();
  },[isSingle]);
  const valueRef=useRef(value);
  valueRef.current=value;
  const onChangeRef=useRef(onChange);
  onChangeRef.current=onChange;
  const pasteCtrl=useRef<AbortController | null>(null);
  const cancelPaste=()=>{pasteCtrl.current?.abort();pasteCtrl.current=null;setBatchLoading(null);};
  const selected=new Set(value);
  const rawQ=term.trim();
  const q=rawQ.toLowerCase();
  const hasRemoteSearch=Boolean(searchPage || searchIds);
  const [answer, setAnswer] = useState<{q:string; ids?:readonly string[]; page:number; hasMore:boolean; total?:number; loadingMore?:boolean; error?:boolean}>();
  const [attempt,retry] = useState(0);
  const loadMoreCtrl=useRef<AbortController | null>(null);
  useEffect(()=>()=>{pasteCtrl.current?.abort();pasteCtrl.current=null;setBatchLoading(null);},[resolveBatchCodes]);
  useEffect(()=>{
    loadMoreCtrl.current?.abort();
    loadMoreCtrl.current=null;
    if(!q || !hasRemoteSearch || !open){setAnswer(undefined);return;}
    const isInstant = Boolean((searchPage as { readonly instant?: boolean } | undefined)?.instant);
    if (!isInstant) setAnswer(undefined);
    const request=new AbortController();
    const runSearch = async()=>{
      try {
        if(searchPage){
          const res=await searchPage(rawQ,1,request.signal);
          if(!request.signal.aborted)setAnswer({q,ids:res.ids,page:1,hasMore:res.hasMore,...(res.total!==undefined?{total:res.total}:{})});
        }else if(searchIds){
          const ids=await searchIds(rawQ,request.signal);
          if(!request.signal.aborted)setAnswer({q,ids,page:1,hasMore:false});
        }
      } catch {
        if(!request.signal.aborted)setAnswer({q,page:1,hasMore:false,error:true});
      }
    };
    if (isInstant) {
      void runSearch();
      return ()=>{request.abort();loadMoreCtrl.current?.abort();loadMoreCtrl.current=null;};
    }
    const timer=window.setTimeout(runSearch,180);
    return ()=>{window.clearTimeout(timer);request.abort();loadMoreCtrl.current?.abort();loadMoreCtrl.current=null;};
  },[searchPage,searchIds,hasRemoteSearch,q,rawQ,open,attempt]);

  const loadMoreRemote=()=>{
    if(!searchPage || !q || !open || !answer || answer.q!==q || !answer.hasMore || answer.loadingMore)return;
    loadMoreCtrl.current?.abort();
    const ctrl=new AbortController();
    loadMoreCtrl.current=ctrl;
    const nextPage=answer.page+1;
    setAnswer(prev=>prev&&prev.q===q?{...prev,loadingMore:true}:prev);
    void searchPage(rawQ,nextPage,ctrl.signal).then(res=>{
      if(ctrl.signal.aborted)return;
      setAnswer(prev=>{
        if(!prev || prev.q!==q)return prev;
        const merged=[...new Set([...(prev.ids??[]),...res.ids])];
        return {q,ids:merged,page:nextPage,hasMore:res.hasMore,loadingMore:false,...(res.total!==undefined?{total:res.total}:prev.total!==undefined?{total:prev.total}:{})};
      });
      show(n=>Math.max(n,nextPage*20));
    }).catch(()=>{
      if(!ctrl.signal.aborted)setAnswer(prev=>prev&&prev.q===q?{...prev,loadingMore:false}:prev);
    });
  };

  const byId=new Map(products.map(p=>[p.id,p]));
  const resolve=(ids:readonly string[])=>ids.map(id=>byId.get(id)).filter((p):p is ProductChoice=>!!p);
  const directBatchLoading = Boolean(batchLoading && !batchLoading.fromBatchTab);
  const batchTabLoading = Boolean(batchLoading && batchLoading.fromBatchTab);
  const showingHistory = !q && !directBatchLoading && tab==='history';
  const showingBatch = !isSingle && !q && !directBatchLoading && tab==='batch';
  const items = directBatchLoading
    ? []
    : q ? hasRemoteSearch ? resolve(answer?.q===q ? answer.ids??[] : []) : products.filter(p=>[p.name,p.styleCode,p.systemCode].some(s=>s.toLowerCase().includes(q)))
    : showingHistory || showingBatch ? [] : resolve(value);
  const rowCount = directBatchLoading ? 0 : showingHistory ? history.length : items.length;
  const isSelectable=(item:ProductChoice)=>allowDisabledSelection || !item.disabled;
  const choices=items.filter(isSelectable);
  const all=!!choices.length && choices.every(p=>selected.has(p.id));
  const active=items[index]??items[0];
  const selectedItems=resolve(value);
  const first=selectedItems[0];
  const visibleTagCount=useMemo(
    ()=>isSingle ? 1 : computeProductTagCount(selectedItems.map(p=>p.styleCode),boxWidth,value.length),
    [isSingle,selectedItems,boxWidth,value.length],
  );
  const shownItems=selectedItems.slice(0,visibleTagCount);
  const hiddenCount=Math.max(0,value.length-shownItems.length);
  const full=!hasRemoteSearch && products.length>0 && products.every(p=>!isSelectable(p) || selected.has(p.id)) && !!value.length;
  function remember(ids:string[]){
    save(ids);

    try {localStorage.setItem(historyKey,JSON.stringify(ids));}catch{}
  }
  useEffect(()=>{save(memory(historyKey));},[historyKey]);
  useEffect(()=>{if(disabled){cancelPaste();setOpen(false);setTerm('');}},[disabled]);
  const beforeErase=useRef('');
  function recordSearch(word=term.trim()){
    if(word && word.length<=100)remember([word,...history.filter(x=>x.toLowerCase()!==word.toLowerCase())].slice(0,15));
  }
  function replay(word:string){
    cancelPaste();
    reset(word);
    input.current?.focus();
  }
  function reset(next:string){
    if(!next.trim() && q)recordSearch(beforeErase.current || term.trim());
    beforeErase.current='';
    setTerm(next);tell('');move(0);show(20);
    if(scroll.current)scroll.current.scrollTop=0;
  }
  function visible(next:boolean){
    if(disabled && next)return;
    setOpen(next);
    if(!next){cancelPaste();reset('');setTab('history');setBatchReport(null);flashInlineHint('');}
    else {const ids=memory(historyKey);save(ids);requestAnimationFrame(()=>input.current?.focus());}
  }
  function update(ids:string[]):boolean{
    const next=[...new Set(ids)];
    if(next.length>100){tell('最多选择 100 款，已保留原选择');return false;}
    const added=next.filter(k=>!selected.has(k));
    if(added.length)recordSearch();
    onChange(next);tell('');
    input.current?.focus();
    return true;
  }
  function pick(item:ProductChoice){
    if(!isSelectable(item))return;
    if(isSingle){
      recordSearch();
      onChange([item.id]);
      tell('');
      visible(false);
      return;
    }
    if(update(selected.has(item.id)?value.filter(k=>k!==item.id):[...value,item.id]) && term.trim()) reset('');
    input.current?.focus();
  }
  function navigate(i:number){
    const next=Math.max(0,Math.min(rowCount-1,i));
    move(next);show(n=>Math.max(n,next+1));
    requestAnimationFrame(()=>document.getElementById(listId+'-'+next)?.scrollIntoView({block:'nearest'}));
  }
  function runBatchText(raw:string, fromBatchTab=false){
    if(isSingle)return false;
    if(raw.length>65536){if(!open)setOpen(true);setBatchReport(null);tell("粘贴内容过长，请分批粘贴");return true;}
    const seen=new Set<string>();
    const codes:string[]=[];
    let tokenCount=0;
    for(const token of raw.split(/[\s,，;；、]+/)){
      if(!token)continue;
      tokenCount++;
      const lower=token.toLowerCase();
      if(seen.has(lower))continue;
      seen.add(lower);
      codes.push(token);
    }
    if(new TextEncoder().encode(raw).length>65536||codes.length>100||codes.some(c=>c.length>100)){
      if(!open)setOpen(true);setBatchReport(null);tell('请分批粘贴，最多 100 款，每个款号不超过 100 字符');return true;
    }
    if(!codes.length){
      if(fromBatchTab)tell('请先粘贴或输入款号');
      return false;
    }
    if(!fromBatchTab && tokenCount<2)return false;
    if(!open)setOpen(true);
    setBatchReport(null);
    if(resolveBatchCodes){
      pasteCtrl.current?.abort();
      const ctrl=new AbortController();
      pasteCtrl.current=ctrl;
      if(!fromBatchTab){setTerm('');if(tab==='batch')setTab('selected');}
      tell('');
      setBatchLoading({count:codes.length,fromBatchTab});
      void resolveBatchCodes(codes,ctrl.signal).then(res=>{
        if(ctrl.signal.aborted || pasteCtrl.current!==ctrl)return;
        pasteCtrl.current=null;
        setBatchLoading(null);
        const matchedIds='matchedIds' in res ? res.matchedIds : res;
        const unmatched='matchedIds' in res ? (res.unmatchedCodes ?? []) : [];
        const latest=valueRef.current;
        const merged=[...new Set([...latest,...matchedIds])];
        if(merged.length>100){tell('最多选择 100 款，已保留原选择');return;}
        reset('');
        if(matchedIds.length>0){
          setTab('selected');
          onChangeRef.current(merged);
          if(fromBatchTab)setBatchText(unmatched.join('\n'));
        }else if(!fromBatchTab){
          setTab(latest.length>0?'selected':'history');
        }
        input.current?.focus();
        if(unmatched.length>0 || matchedIds.length===0){
          setBatchReport({matched:matchedIds.length,unmatched:unmatched.length?unmatched:codes});
        }else{
          flashInlineHint(`已匹配 ${matchedIds.length} 款`);
        }
      }).catch(()=>{
        if(ctrl.signal.aborted || pasteCtrl.current!==ctrl)return;
        pasteCtrl.current=null;
        setBatchLoading(null);
        tell('批量匹配款号失败，请重试');
      });
      return true;
    }
    const matched:ProductChoice[]=[];
    const unmatched:string[]=[];
    for(const code of codes){
      const hit=products.find(p=>isSelectable(p) && p.styleCode.toLowerCase()===code.toLowerCase());
      if(hit)matched.push(hit);
      else unmatched.push(code);
    }
    if(new Set([...value,...matched.map(p=>p.id)]).size>100){tell('最多选择 100 款，已保留原选择');return true;}
    reset('');
    if(matched.length>0){
      setTab('selected');
      update([...value,...matched.map(p=>p.id)]);
      if(fromBatchTab)setBatchText(unmatched.join('\n'));
    }else if(!fromBatchTab){
      setTab(value.length>0?'selected':'history');
    }
    if(unmatched.length>0 || matched.length===0){
      setBatchReport({matched:matched.length,unmatched});
    }else{
      flashInlineHint(`已匹配 ${matched.length} 款`);
    }
    return true;
  }
  function paste(e:React.ClipboardEvent){
    if(isSingle)return;
    const raw=e.clipboardData.getData('text');
    if(runBatchText(raw,false))e.preventDefault();
  }
  const menu=<div className={`nj-products${isSingle ? ' nj-products--single' : ''}`} onMouseDown={e=>{if(!(e.target as HTMLElement).closest('.nj-photo,textarea,.arco-textarea-wrapper'))e.preventDefault();}}
    onKeyDown={e=>{if(e.key==='Escape'){visible(false);input.current?.focus();}}}>
    <div className="nj-product-left" style={isSingle && isInline && boxWidth > 0 ? { width: showingHistory ? boxWidth : Math.max(boxWidth, 420) } : undefined}>
      <header>
        <div className="nj-product-head-title">
          <b>{directBatchLoading ? '已选商品' : q ? `搜索结果 · ${answer?.q===q && answer.total!==undefined ? `${items.length}/${answer.total}` : items.length}` : showingBatch ? '批量粘贴款号' : !isSingle && tab==='selected' ? '已选商品 · '+value.length : '最近搜索'}</b>
          {directBatchLoading && batchLoading ? (
            <span className="nj-product-inline-loading" role="status">
              <Spin size={12} />
              <span>正在识别 {batchLoading.count} 个款号…</span>
            </span>
          ) : !q && !!inlineHint ? (
            <span className="nj-product-inline-hint" role="status">{inlineHint}</span>
          ) : null}
        </div>
        {!isSingle && !q && !directBatchLoading && (
          <div className="nj-product-head-actions">
            {showingHistory && <button type="button" onClick={()=>{reset('');setTab('batch');}}>批量粘贴</button>}
            {showingHistory && !!value.length && <button type="button" onClick={()=>{reset('');setTab('selected');}}>已选 {value.length}</button>}
            {showingHistory && !value.length && !!history.length && <button type="button" onClick={()=>{remember([]);reset('');}}>清空记录</button>}
            {tab==='selected' && !!value.length && <button type="button" onClick={()=>{cancelPaste();update([]);setTab('history');setBatchReport(null);flashInlineHint('');}}>清空</button>}
            {tab!=='history' && <button type="button" onClick={()=>{cancelPaste();reset('');setTab('history');}}>返回</button>}
          </div>
        )}
        {isSingle && showingHistory && !!history.length && <button type="button" onClick={()=>{remember([]);reset('');}}>清空记录</button>}
        {!isSingle && !directBatchLoading && !!q && !!choices.length && <button type="button" onClick={()=>{if(update(all?value.filter(k=>!choices.some(p=>p.id===k)):[...value,...choices.map(p=>p.id)]) && term.trim())reset('');input.current?.focus();}}>{all?'取消全选':'全选'}</button>}
      </header>
      {!!note && (
        <div className="nj-product-inline-alert" role="status">
          <span>{note}</span>
          <button type="button" aria-label="关闭提示" onClick={()=>tell('')}>×</button>
        </div>
      )}
      {batchReport && (
        <div className="nj-product-batch-report" role="status">
          <div className="nj-product-batch-report-head">
            <span>
              {batchReport.matched > 0
                ? `已匹配 ${batchReport.matched} 款，${batchReport.unmatched.length} 个未找到`
                : `${batchReport.unmatched.length} 个款号未找到`}
            </span>
            <div className="nj-product-batch-report-btns">
              {batchReport.unmatched.length > 0 && (
                <button type="button" onClick={async()=>{
                  try{await navigator.clipboard.writeText(batchReport.unmatched.join('\n'));setBatchReport(r=>r?{...r,copied:true}:null);}catch{}
                }}>{batchReport.copied ? '已复制' : '复制未匹配'}</button>
              )}
              <button type="button" aria-label="关闭提示" onClick={()=>setBatchReport(null)}>×</button>
            </div>
          </div>
          {batchReport.unmatched.length > 0 && (
            <div className="nj-product-batch-missed">
              {batchReport.unmatched.slice(0, 12).map(code=><code key={code}>{code}</code>)}
              {batchReport.unmatched.length > 12 && <span>等 {batchReport.unmatched.length} 个</span>}
            </div>
          )}
        </div>
      )}
      {showingBatch ? (
        <div className="nj-product-batch-box">
          <Input.TextArea
            className="nj-product-batch-textarea"
            autoSize={{ minRows: 4, maxRows: 7 }}
            disabled={batchTabLoading}
            value={batchText}
            placeholder="直接粘贴多个款号（每行一个，或用空格、逗号分隔，最多 100 款）"
            onChange={setBatchText}
          />
          <div className="nj-product-batch-foot">
            <span className="nj-product-batch-tip">也可直接在上方输入框按 Ctrl+V / ⌘V 粘贴</span>
            <div className="nj-product-batch-btns">
              {batchText.trim() && <Button size="small" disabled={batchTabLoading} onClick={()=>setBatchText('')}>清空</Button>}
              <Button type="primary" size="small" loading={batchTabLoading} disabled={!batchText.trim() && !batchTabLoading} onClick={()=>runBatchText(batchText,true)}>
                {batchTabLoading ? '识别中…' : '识别并添加'}
              </Button>
            </div>
          </div>
        </div>
      ) : directBatchLoading && batchLoading ? (
        <>
          <div className="nj-product-row nj-product-head"><span/><span>款号</span><span>商品名称</span></div>
          <div className="nj-product-scroll" aria-busy="true" aria-label="正在识别款号">
            {Array.from({ length: Math.min(Math.max(batchLoading.count, 2), 4) }, (_, idx) => (
              <div key={idx} className="nj-product-skel-row">
                <span className="nj-skel-bar" style={{ width: 14, height: 14 }} />
                <span className="nj-skel-bar" style={{ width: idx % 2 === 0 ? 124 : 112, height: 13 }} />
                <span className="nj-skel-bar" style={{ width: idx % 2 === 0 ? '68%' : '54%', height: 13 }} />
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          {!showingHistory && items.length>0&&<div className="nj-product-row nj-product-head">{!isSingle && <span/>}<span>款号</span><span>商品名称</span></div>}
          <div id={listId} role="listbox" aria-label="商品候选" aria-multiselectable={!isSingle} ref={scroll} className="nj-product-scroll"
            onScroll={e=>{const el=e.currentTarget;if(el.scrollHeight-el.scrollTop-el.clientHeight<36){show(n=>n+20);loadMoreRemote();}}}>
            {showingHistory && history.map((word,i)=><div className="nj-product-row nj-keyword" key={word}>
              <button id={listId+'-'+i} role="option" aria-selected={false} tabIndex={-1} title={word}
                className={index===i?'current':''} onMouseEnter={()=>move(i)} onClick={()=>replay(word)}>{word}</button>
              <button type="button" className="remove" aria-label={'删除最近搜索 '+word} onClick={()=>{remember(history.filter(x=>x!==word));move(0);}}><svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" /></svg></button>
            </div>)}
            {!rowCount&&<div className="nj-product-none">{q && hasRemoteSearch && answer?.q!==q ? '正在读取商品…' : q && answer?.error ? <span role="alert">读取失败，<button onClick={()=>retry(n=>n+1)}>重试</button></span> : q?'没有匹配商品，请更换关键词':showingHistory?'暂无最近搜索':'暂无已选商品'}</div>}
            {items.slice(0,page).map((p,i)=><div key={p.id} className="nj-product-row">
              <button id={listId+'-'+i} role="option" aria-selected={selected.has(p.id)} tabIndex={-1}
                disabled={!isSelectable(p)} className={active===p?'current':''} onMouseEnter={()=>move(i)} onClick={()=>{move(i);pick(p);}}>
                {!isSingle && <input type="checkbox" checked={selected.has(p.id)} readOnly tabIndex={-1} aria-hidden/>}
                <span className="nj-product-code-cell" title={p.styleCode}>{p.styleCode}</span>
                <span title={p.name+(p.disabled?'（已停用）':'')}>{p.name}{p.disabled?'（已停用）':''}</span>
              </button>
            </div>)}
            {q && answer?.q===q && answer.loadingMore ? <div className="nj-product-none">正在加载更多…</div> : null}
          </div>
        </>
      )}
    </div>
    {!showingHistory && !showingBatch && !directBatchLoading && active && <ProductInfo key={active.id} item={active} read={readDetail} cache={detailCache}/>}
  </div>;
  return <Trigger trigger="click" position="bl" popupAlign={popupAlign} className="nj-popup" duration={0}
    disabled={disabled} popupVisible={open && !disabled} onVisibleChange={visible} popup={()=>menu}>
    <div ref={boxRef} className={'nj-product-input nj-multi'+(isSingle?' nj-product-input--single':'')+(isInline?' nj-product-input--inline':'')+(disabled?' nj-product-input--disabled':'')+(Boolean(term)?' is-typing':'')+(open && !disabled?' open':'')} onMouseDown={e=>{if(disabled){e.preventDefault();return;}if(e.target!==input.current)e.preventDefault();}}>
      {!isSingle && first && <div className="nj-product-tags">
        {full ? <span className="nj-product-all">全部商品</span> : <>
          {shownItems.map(item=>(
            <span key={item.id} className="nj-product-tag">
              <button
                type="button"
                className="nj-product-tag-code"
                title={`${item.styleCode}${item.name ? ` · ${item.name}` : ''}（点击复制款号）`}
                onClick={async e=>{
                  e.stopPropagation();if(!open)visible(true);
                  try{await navigator.clipboard.writeText(item.styleCode);flashInlineHint('款号已复制');}catch{tell('请手动复制 '+item.styleCode);}
                }}
              >
                {item.styleCode}
              </button>
              {!disabled && (
                <button
                  type="button"
                  className="nj-product-tag-close"
                  aria-label={`移除 ${item.styleCode}`}
                  title={`移除 ${item.styleCode}`}
                  onClick={e=>{
                    e.stopPropagation();
                    cancelPaste();
                    const next=value.filter(k=>k!==item.id);
                    update(next);
                    if(!next.length && tab==='selected')setTab('history');
                  }}
                >
                  ×
                </button>
              )}
            </span>
          ))}
          {hiddenCount>0 && <button type="button" className="nj-select-more" title={`查看全部 ${value.length} 款已选商品`} onClick={e=>{e.stopPropagation();cancelPaste();visible(true);setTab('selected');}}>+{hiddenCount}</button>}
        </>}
      </div>}
      {isSingle && !term && first && (
        <span className="nj-product-single-val" title={`${first.styleCode} ${first.name}`}>
          <strong>{first.styleCode}</strong>
          <span>{first.name}</span>
        </span>
      )}
      <input id={id} ref={input} role="combobox" aria-label="商品" autoComplete="off" aria-expanded={open} aria-controls={listId}
        aria-activedescendant={open&&rowCount?listId+'-'+(index<rowCount?index:0):undefined}
        disabled={disabled}
        placeholder={first?'':(placeholder ?? '款号 / 名称 / 货号')} value={term} onPaste={isSingle ? undefined : paste}
        onClick={e=>{if(open)e.stopPropagation();}} onFocus={()=>{if(!open){const ids=memory(historyKey);save(ids);}}}
        onChange={e=>{
          cancelPaste();
          const text=e.target.value;
          const original=beforeErase.current || term.trim();
          setOpen(true);setTab('history');reset(text);
          if(text.trim() && (e.nativeEvent as InputEvent).inputType?.startsWith('delete'))beforeErase.current=original;
        }}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return;
          if(e.key==='Escape'||e.key==='Tab'){visible(false);return;}
          if(e.key==='Backspace'&&!term&&value.length){update(value.slice(0,-1));return;}
          if(!['ArrowDown','ArrowUp','Home','End','Enter'].includes(e.key))return;
          e.preventDefault();
          if(directBatchLoading)return;
          if(!open){visible(true);return;}
          if(e.key==='Enter'){if(showingHistory && history[index])replay(history[index]);else if(active)pick(active);return;}
          navigate(e.key==='Home'?0:e.key==='End'?rowCount-1:index+(e.key==='ArrowDown'?1:-1));
        }}/>
      {!isInline && !disabled && !!value.length&&!term&&<button type="button" className="nj-field-clear" title="清空已选商品" aria-label="清空已选商品" onClick={e=>{e.stopPropagation();cancelPaste();update([]);}}>×</button>}
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">{open?<><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></>:<path d="m6 9 6 6 6-6"/>}</svg>
    </div>
  </Trigger>;
}
