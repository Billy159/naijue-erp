import { useRuntimeTabs } from '../common/ui.tsx';
import { useEffect, useLayoutEffect, useRef, useState, useMemo, Component, type ReactNode } from 'react';
import { canViewConfidentialProductPrices, canViewProductSupplier, canViewProductYear, type ProductFullPageReadOnlyReader, type ProductReadOnlyPageTab } from '../../../products/index.ts';
import type { ProductBarcodeQuery, ProductBarcodeQueryResult, ProductPriceDetails, ProductStockOverviewQuery, ProductStockOverviewResult } from '../../../../../../packages/application/src/product-read-services.ts';
import { formatQuantity, type ProductBasics, type ProductSpecifications, type ProductImages, type Selection } from '../../../inventory/index.ts';
import { ReadScope } from '../../../loading/index.ts';
import { HttpQueryError, type HttpQueryOptions } from '../../../transport/index.ts';
import { entityId } from '../../../../../../packages/domain/src/index.ts';
import { SourceModal } from '../catalogue/pages.tsx';
import { mountBarcodeSchemeDetail } from '../catalogue/pages.tsx';
import { createDictionaryHttpReader } from '../../../product-settings/index.ts';
import type { DictionaryBarcodeScheme } from '../../../../../../packages/application/src/settings-read-services.ts';
import { SingleChoice } from '../common/ui.tsx';
import { useProductRead, ReadNotice, StockReadNotice } from './shared.tsx';
import { copyProductCode } from '../../../components/copy-product-code.ts';
import { ProductPhotos } from './shared.tsx';
import { createRoot } from 'react-dom/client';

export const productTabs=[['base','基础资料'],['specs','规格'],['barcodes','条码'],['prices','价格'],['images','图片'],['stock','库存']] as const;
export const priceFields=[['purchase_price','采购价'],['retail_price','零售价'],['wholesale5_price','五级批发价（工厂店供货价）'],['wholesale6_price','六级批发价（贴牌价）'],['wholesale7_price','七级批发价（批发价）'],['wholesale8_price','八级批发价（代理商供货价）'],['wholesale9_price','九级批发价（工厂店零售价）'],['wholesale10_price','十级批发价（葛玉珠）'],['minimum_price','最低售价']] as const;
export interface ProductDetailOptions {scope:ReadScope;http:HttpQueryOptions;product:Selection;reader:ProductFullPageReadOnlyReader;onAccessFailure:(error:HttpQueryError)=>void;onOpenInventory:(product:Selection)=>void;close:()=>void}
export function ProductDetail(p:ProductDetailOptions){
 const [tab,setTab]=useState<ProductReadOnlyPageTab>('base'),[visited,setVisited]=useState<ReadonlySet<ProductReadOnlyPageTab>>(new Set(['base'])),[heading,setHeading]=useState(p.product.label);
 const [stockMode,setStockMode]=useState<ProductStockOverviewQuery['warehouseMode']>('NON_ZERO');
 const pagePositions=useRef(new Map<ProductReadOnlyPageTab,{left:number;top:number}>()),pendingPosition=useRef<{scope:ReadScope;productId:string;tab:ProductReadOnlyPageTab;left:number;top:number}|null>(null);
 const changeTab=(next:ProductReadOnlyPageTab)=>{
  if(next===tab||!p.scope.active)return;
  const scrolling=document.scrollingElement??document.documentElement;
  pagePositions.current.set(tab,{left:scrolling.scrollLeft,top:scrolling.scrollTop});
  pendingPosition.current={scope:p.scope,productId:p.product.id,tab:next,...(pagePositions.current.get(next)??{left:0,top:0})};
  setVisited(old=>new Set([...old,next]));setTab(next);
 };
 useLayoutEffect(()=>()=>{pagePositions.current.clear();pendingPosition.current=null;},[p.scope,p.product.id]);
 useLayoutEffect(()=>{
  const position=pendingPosition.current;pendingPosition.current=null;
  if(!position||!p.scope.active||position.scope!==p.scope||position.productId!==p.product.id||position.tab!==tab)return;
  window.scrollTo({left:position.left,top:position.top,behavior:'instant'});
 },[tab,p.scope,p.product.id]);
 const basic=useProductRead<{productId:string},ProductBasics|null>(p.scope,p.reader.base?.read,{productId:entityId('product',p.product.id)},tab==='base',p.onAccessFailure);
 const specs=useProductRead<{productId:string},ProductSpecifications|null>(p.scope,p.reader.specs?.read,{productId:entityId('product',p.product.id)},tab==='specs'||tab==='images',p.onAccessFailure);
 useEffect(()=>{const data=basic.snapshot.success?.data;if(data)setHeading(data.code+' · '+data.name);},[basic.snapshot.success]);
 const base=basic.snapshot.success?.data;const inventoryProduct=base?.productId===p.product.id?{id:p.product.id,label:base.code+' · '+base.name}:p.product;
 const title=useRef<HTMLHeadingElement>(null);useLayoutEffect(()=>title.current?.focus({preventScroll:true}),[]);
 const tabs = useRuntimeTabs({ label: '商品详情', items: productTabs, selected: tab, onSelect: changeTab, className: 'tabs' });
 if(!p.scope.active)return null;
 return <div className="pc-detail-workbench"><div className="pc-detail-sticky"><div className="gold-head iw-head pc-page-head"><h1 ref={title} tabIndex={-1}>{heading}</h1><div className="actions iw-head-actions"><button type="button" className="btn" onClick={p.close}>返回列表</button></div></div>{tabs.header}</div><section className="pc-editor-body pc-detail-body" {...tabs.panel}>
 {tab==='base'&&<div><ReadNotice phase={basic.snapshot.phase} retry={()=>void basic.query.run({productId:entityId('product',p.product.id)})} cancel={()=>basic.query.cancel()}/>{basic.snapshot.phase==='success'&&!basic.snapshot.success?.data?<div className="empty">商品不存在</div>:basic.snapshot.success?.data&&<BaseBody data={basic.snapshot.success.data} showSupplier={canViewProductSupplier(p.scope.identity)} showYear={canViewProductYear(p.scope.identity)}/>}</div>}
 {tab==='specs'&&<div><ReadNotice phase={specs.snapshot.phase} retry={()=>void specs.query.run({productId:entityId('product',p.product.id)})} cancel={()=>specs.query.cancel()}/>{specs.snapshot.success?.data?<SpecsBody data={specs.snapshot.success.data}/>:specs.snapshot.phase==='success'&&<div className="empty">商品规格资料未取得</div>}</div>}
 {visited.has('barcodes')&&<Barcodes {...p} active={tab==='barcodes'}/>}
 {visited.has('prices')&&<Prices {...p} active={tab==='prices'}/>}
 {tab==='images'&&<ReadNotice phase={specs.snapshot.phase} retry={()=>void specs.query.run({productId:entityId('product',p.product.id)})} cancel={()=>specs.query.cancel()}/>}
 {visited.has('images')&&<Photos {...p} active={tab==='images'} specs={specs.snapshot.success?.data??null}/>}
 {tab==='stock'&&<Stock key={p.product.id} {...p} product={inventoryProduct} mode={stockMode} onMode={setStockMode}/>}
 </section></div>;
}
export function Field(p:{name:string;value:React.ReactNode}){return <div className="field"><span className="pc-field-caption">{p.name.replace(/\s*\*$/,'')}{p.name.endsWith('*')&&<span className="ui-required"> *</span>}</span><span className="pc-read-value">{p.value??'—'}</span></div>;}
function BaseBody({data:d,showSupplier,showYear}:{data:ProductBasics;showSupplier:boolean;showYear:boolean}){
 const [copied,setCopied]=useState(false);
 return <div className="pc-form-grid pc-base-grid"><Field name="款号" value={<button type="button" className="btn ghost" style={{padding:'0 4px',fontWeight:600}} title="点击复制款号" onClick={()=>{void copyProductCode(d.code,()=>{setCopied(true);window.setTimeout(()=>setCopied(false),1800);});}}>{d.code}{copied?' · 已复制':''}</button>}/>{[['商品名称',d.name],['零售价',d.retailPrice?'¥'+d.retailPrice:null],['商品分类',d.categoryLabel],...(showYear?[['年份',d.yearLabel]]:[]),['季节',d.seasonLabel],...(showSupplier?[['供应商',d.supplierLabel]]:[]),['厚薄',d.thickness],['领型 / 裤型',d.collarPantsType],['系统货号',d.systemCode]].map(([name,value])=><Field key={name} name={name!} value={value??'—'}/>)}</div>;
}
export function SpecsBody({data:d}:{data:ProductSpecifications}){return <div className="pc-spec-stack"><section className="pc-spec-section"><div className="pc-section-line"><h3>颜色</h3></div><div className="pc-spec-values">{d.colors.length?d.colors.map(x=><span className="pc-spec-value" key={x.id}>{x.label}</span>):<span className="hint">未设置</span>}</div></section><section className="pc-spec-section"><div className="pc-section-line"><h3>尺码组</h3></div><div className="pc-spec-group"><span>选择尺码组</span><span className="pc-read-value" title={d.sizes.map(x=>x.label).join(' / ')}>{d.sizeGroup?.label??'未设置'}</span></div>{d.sizeGroup&&<small className="hint">{d.sizes.map(size=>size.label).join(' / ')||'尺码资料未提供'}</small>}</section><section className="pc-spec-section"><div className="pc-section-line"><h3>版型</h3></div><div className="pc-spec-values">{d.fits.length?d.fits.map(x=><span className="pc-spec-value" key={x.id}>{x.label}</span>):<span className="hint">未设置</span>}</div></section>{d.sizeGroup===null&&d.skus.length>0&&<details className="pc-historical-skus"><summary>原规格资料 <span>尺码组资料未提供，原始身份保留</span></summary><div className="table-scroll"><table><thead><tr><th>原始 SKU</th><th>颜色</th><th>版型</th><th>尺码</th><th>完整历史条码</th><th>仓库 / 库存</th></tr></thead><tbody>{d.skus.map(sku=><tr key={sku.id}><td>{sku.id}</td><td>{d.colors.find(x=>x.id===sku.colorId)?.label??'未提供'}</td><td>{d.fits.find(x=>x.id===sku.fitId)?.label??'未提供'}</td><td>{d.sizes.find(x=>x.id===sku.sizeId)?.label??'未提供'}</td><td>未取得</td><td>未取得</td></tr>)}</tbody></table></div></details>}</div>;}
function Prices(p:ProductDetailOptions&{active:boolean}){const {query,snapshot}=useProductRead<{productId:string},ProductPriceDetails|null>(p.scope,p.reader.prices?.read,{productId:entityId('product',p.product.id)},p.active,p.onAccessFailure);const data=snapshot.success?.data;const visibleFields=canViewConfidentialProductPrices(p.scope.identity)?priceFields:priceFields.filter(([key])=>key==='retail_price');if(!p.active)return null;return <><ReadNotice phase={snapshot.phase} retry={()=>void query.run({productId:entityId('product',p.product.id)})} cancel={()=>query.cancel()}/>{data?<div className="pc-price-wrap"><div className="pc-price-paste"><span>价格</span><small>价格资料 · 只读</small></div><table className="pc-price-table"><thead><tr><th>价格类型</th><th>金额</th></tr></thead><tbody>{visibleFields.map(([key,label])=><tr key={key}><th scope="row">{label}</th><td><span className="pc-read-value">{data.prices[key]??''}</span></td></tr>)}</tbody></table><small className="hint">空白表示未设置；0 表示价格为零。</small></div>:snapshot.phase==='success'&&<div className="empty">商品价格资料未取得</div>}</>;}
function Photos(p:ProductDetailOptions&{active:boolean;specs:ProductSpecifications|null}){const {query,snapshot}=useProductRead<{productId:string},ProductImages|null>(p.scope,p.reader.images?.read,{productId:entityId('product',p.product.id)},p.active,p.onAccessFailure);const data=snapshot.success?.data;if(!p.active)return null;return <><ReadNotice phase={snapshot.phase} retry={()=>void query.run({productId:entityId('product',p.product.id)})} cancel={()=>query.cancel()}/>{snapshot.phase==='success'&&!data&&<div className="empty">图片资料未取得</div>}{data&&p.reader.images&&<ProductPhotos images={data.images} colors={p.specs?.colors??null} scope={p.scope} denied={p.onAccessFailure} readOriginal={async(imageId,signal)=>(await p.reader.images!.readImage({parameters:{productId:entityId('product',p.product.id),imageId},signal,identity:p.scope.identity,routeInstanceId:p.scope.routeInstanceId,entityId:p.product.id})).url}/>}</>;}
function Stock(p:ProductDetailOptions&{mode:ProductStockOverviewQuery['warehouseMode'];onMode:(mode:ProductStockOverviewQuery['warehouseMode'])=>void}){
 const initial={productId:entityId('product',p.product.id),warehouseMode:'ALL' as const};
 const {query,snapshot}=useProductRead<ProductStockOverviewQuery,ProductStockOverviewResult|null>(p.scope,p.reader.stock?.readOverview,initial,true,p.onAccessFailure,{revalidateOnActivation:true});
 const result=snapshot.success?.data;
 const data=p.scope.active&&result?.productId===p.product.id&&result.warehouseMode==='ALL'?result:null;
 const items=data?(p.mode==='ALL'?data.items:data.items.filter(row=>row.state==='UNKNOWN'||row.quantity!=='0')):[];
 return <><StockReadNotice phase={snapshot.phase} hasPrevious={!!data} retry={()=>void query.run(initial)} cancel={()=>query.cancel()}/>
 {data&&<><div className="pc-stock-head"><strong>{data.coverage==='ALL_BUSINESS_WAREHOUSES'?'总库存':'当前可查看库存'}：{data.total.state==='KNOWN'?formatQuantity(data.total.quantity!):'未知'}</strong><div>
 <button type="button" className="btn ghost" onClick={()=>p.onMode(p.mode==='ALL'?'NON_ZERO':'ALL')}>{p.mode==='ALL'?'仅看有库存':'查看全部仓库'}</button>
 <button type="button" className="btn ghost" onClick={()=>p.onOpenInventory(p.product)}>查看详细库存</button>
 </div></div><table className="pc-stock-overview" aria-busy={snapshot.phase==='loading'}><thead><tr><th>仓库</th><th className="num">现存量</th></tr></thead><tbody>
 {items.map(row=><tr key={row.warehouseId}><td>{row.warehouseName}</td><td className="num">{row.state==='KNOWN'?formatQuantity(row.quantity!):'未知'}</td></tr>)}
 </tbody></table>{!items.length&&<div className="empty">{data.counts.unknownWarehouses?'存在未知库存，尚不能确认全仓为 0':!data.counts.authorizedWarehouses?'当前暂无可查看仓库':data.coverage==='ALL_BUSINESS_WAREHOUSES'?'各仓库当前库存为 0':'当前可查看仓库库存为 0'}</div>}</>}
 {snapshot.phase==='success'&&!data&&<div className="empty">商品库存资料未取得</div>}</>;
}
function DetailPager(p:{page:number;size:20|50|100;total:number;disabled:boolean;change:(page:number,size:20|50|100)=>void}){return <div className="pc-pagination"><div className="ui-single-host"><SingleChoice pagination label="每页条数" value={String(p.size)} items={[20,50,100].map(value=>({value:String(value),label:value+'条/页'}))} change={value=>p.change(1,Number(value) as 20|50|100)}/></div><span>共 {p.total} 条 · 第 {p.page} / {Math.max(1,Math.ceil(p.total/p.size))} 页</span><button className="btn ghost" disabled={p.disabled||p.page<=1} onClick={()=>p.change(p.page-1,p.size)}>上一页</button><button className="btn ghost" disabled={p.disabled||p.page*p.size>=p.total} onClick={()=>p.change(p.page+1,p.size)}>下一页</button></div>;}
function Barcodes(p:ProductDetailOptions&{active:boolean}){
 const [selected,setSelected]=useState<string|null>(null),[scheme,setScheme]=useState<string|null>(null);const initial:ProductBarcodeQuery={productId:entityId('product',p.product.id),view:'SKU',page:1,pageSize:50};const {query,snapshot}=useProductRead<ProductBarcodeQuery,ProductBarcodeQueryResult|null>(p.scope,p.reader.barcodes?.read,initial,p.active,p.onAccessFailure);const result=snapshot.success?.data,data=result&&'kind'in result?result:null;
 const defaultScheme=data?.defaultScheme,schemeId=defaultScheme?.state==='AVAILABLE'?defaultScheme.schemeId:'';
 const dictionary=useMemo(()=>createDictionaryHttpReader(p.http),[p.http]);
 const schemeRead=useProductRead<{schemeId:string},DictionaryBarcodeScheme|null>(p.scope,dictionary.readBarcodeScheme,{schemeId},false,p.onAccessFailure);
 useEffect(()=>{if(p.active&&schemeId)void schemeRead.query.run({schemeId});return()=>schemeRead.query.cancel();},[p.active,schemeId,schemeRead.query]);
 const schemeName=schemeRead.snapshot.success?.parameters.schemeId===schemeId?schemeRead.snapshot.success.data?.name:null;
 const tableHost=useRef<HTMLDivElement>(null),tablePosition=useRef({left:0,top:0});
 const skuModalPosition=useRef<{node:HTMLDivElement;scope:ReadScope;productId:string;left:number;top:number}|null>(null);
 const openSkuBarcodes=(skuId:string)=>{const node=tableHost.current;skuModalPosition.current=node?{node,scope:p.scope,productId:p.product.id,left:node.scrollLeft,top:node.scrollTop}:null;setSelected(skuId);};
 useEffect(()=>{
  if(selected!==null||!skuModalPosition.current)return;
  const position=skuModalPosition.current;skuModalPosition.current=null;
  if(!p.active||!p.scope.active||position.scope!==p.scope||position.productId!==p.product.id||tableHost.current!==position.node||!position.node.isConnected)return;
  position.node.scrollLeft=position.left;position.node.scrollTop=position.top;
  tablePosition.current={left:position.node.scrollLeft,top:position.node.scrollTop};
 },[selected,p.active,p.scope,p.product.id]);
 useLayoutEffect(()=>{if(p.active&&tableHost.current){tableHost.current.scrollLeft=tablePosition.current.left;tableHost.current.scrollTop=tablePosition.current.top;}},[p.active,snapshot.success]);
 useEffect(()=>{if(!p.active){setSelected(null);setScheme(null);}},[p.active]);
 if(!p.active)return null;
 return <><ReadNotice phase={snapshot.phase} retry={()=>void query.run(snapshot.request?.parameters??initial)} cancel={()=>query.cancel()}/>{data&&<><div className="pc-barcode-tools"><Field name="主条码默认方案" value={defaultScheme?.state==='AVAILABLE'?(schemeName??(schemeRead.snapshot.phase==='error'?'方案名称读取失败':'正在读取方案名称…')):defaultScheme?.state==='NOT_SET'?'未设置':'资料未提供'}/><button className="btn ghost" disabled={defaultScheme?.state!=='AVAILABLE'} onClick={()=>defaultScheme?.state==='AVAILABLE'&&setScheme(defaultScheme.schemeId)}>查看方案</button>{schemeRead.snapshot.phase==='error'&&<button className="btn ghost" onClick={()=>void schemeRead.query.run({schemeId})}>重试名称</button>}</div><small className="hint">修改方案只影响以后新生成的条码，已有条码保持不变。</small><div className="pc-section-line"><h3>当前规格条码</h3></div><div ref={tableHost} onScroll={e=>{tablePosition.current={left:e.currentTarget.scrollLeft,top:e.currentTarget.scrollTop};}} className="pc-detail-table pc-barcode-table"><table><thead><tr>{['颜色','版型','尺码','当前主条码','历史 / 兼容条码','操作'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{data.items.map(row=><tr key={row.skuId}><td>{row.colorLabel??'—'}</td><td>{row.fitLabel??'—'}</td><td>{row.sizeLabel??'—'}</td><td className="pc-barcode-code">{row.main?.barcode??'未生成'}{row.main?.enabled===false?'（停用）':''}</td><td className="pc-barcode-code">{row.firstConfirmedOld?.barcode??'—'}{row.confirmedOldCount>1&&<button className="btn ghost" onClick={()=>openSkuBarcodes(row.skuId)}>+{row.confirmedOldCount-1} 更多</button>}</td><td>{row.bindingCount>0&&<button className="btn ghost" onClick={()=>openSkuBarcodes(row.skuId)}>查看</button>}</td></tr>)}</tbody></table>{!data.items.length&&<div className="empty">当前没有可展示的 SKU 条码</div>}</div><DetailPager page={data.page} size={data.pageSize} total={data.totalSkus} disabled={snapshot.phase==='loading'} change={(page,pageSize)=>void query.run({productId:entityId('product',p.product.id),view:'SKU',page,pageSize})}/></>}{snapshot.phase==='success'&&!result&&<div className="empty">商品条码资料未取得</div>}{snapshot.phase==='success'&&result&&!data&&<p className="inline-error" role="alert">规格条码分页尚未提供。</p>}
 {selected&&<SkuBarcodes {...p} skuId={selected} close={()=>setSelected(null)}/>}{scheme&&<SchemeConsumer {...p} schemeId={scheme} close={()=>setScheme(null)}/>}</>;
}
function SkuBarcodes(p:ProductDetailOptions&{skuId:string}){const initial:ProductBarcodeQuery={productId:entityId('product',p.product.id),skuId:p.skuId,page:1,pageSize:50};const {query,snapshot}=useProductRead<ProductBarcodeQuery,ProductBarcodeQueryResult|null>(p.scope,p.reader.barcodes?.read,initial,true,p.onAccessFailure);const result=snapshot.success?.data,data=result&&!('kind'in result)?result:null;return <SourceModal title="查看全部条码" close={p.close} footer={<button className="btn" onClick={p.close}>关闭</button>}><ReadNotice phase={snapshot.phase} retry={()=>void query.run(snapshot.request?.parameters??initial)} cancel={()=>query.cancel()}/>{data&&<><table><thead><tr>{['条码','类型'].map(x=><th key={x}>{x}</th>)}</tr></thead><tbody>{data.items.map(row=><tr key={row.id}><td>{row.barcode}</td><td>{row.kind==='MAIN'?'主条码':'已确认旧条码'}{!row.enabled?'（停用）':''}</td></tr>)}</tbody></table>{!data.items.length&&<div className="empty">当前规格无条码记录</div>}{data.total>0&&<DetailPager page={data.page} size={data.pageSize} total={data.total} disabled={snapshot.phase==='loading'} change={(page,pageSize)=>void query.run({productId:entityId('product',p.product.id),skuId:p.skuId,page,pageSize})}/>}</>}</SourceModal>;}
export function SchemeConsumer(p:Pick<ProductDetailOptions,'scope'|'http'|'onAccessFailure'>&{schemeId:string;close:()=>void}){
 const host=useRef<HTMLDivElement>(null),latest=useRef(p);latest.current=p;
 const [attempt,setAttempt]=useState(0),[failed,setFailed]=useState(false);
 useEffect(()=>{
  if(!p.scope.active)return;
  let active=true,release:(()=>void)|null=null;
  const child=new ReadScope(p.scope.identity,p.scope.routeInstanceId+':scheme:'+p.schemeId,p.schemeId,()=>{});
  const abort=()=>child.dispose();
  p.scope.signal.addEventListener('abort',abort,{once:true});
  setFailed(false);
  void mountBarcodeSchemeDetail(host.current!,p.schemeId,{scope:child,http:p.http,onAccessFailure:kind=>latest.current.onAccessFailure(new HttpQueryError(kind,kind.toUpperCase()))},()=>latest.current.close())
   .then(dispose=>{if(active&&child.active)release=dispose;else dispose();})
   .catch(()=>{if(active&&child.active&&p.scope.active)setFailed(true);});
  return()=>{active=false;p.scope.signal.removeEventListener('abort',abort);queueMicrotask(()=>{child.dispose();release?.();});};
 },[p.scope,p.schemeId,p.http,attempt]);
 return <><div ref={host}/>{failed&&p.scope.active&&<SourceModal title="条码方案没打开" close={p.close} footer={<><button className="btn" onClick={p.close}>关闭</button><button className="btn primary" onClick={()=>setAttempt(n=>n+1)}>重试</button></>}>
  <p className="inline-error" role="alert">可以再试一次，关闭也不会丢掉当前修改。</p>
 </SourceModal>}</>;
}
class ProductDetailBoundary extends Component<{children:ReactNode;close:()=>void},{failed:boolean}> {
 override state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 override render(){return this.state.failed?<div className="iw-state" role="alert">商品页面暂时无法显示。 <button type="button" className="btn" onClick={this.props.close}>返回商品列表</button></div>:this.props.children;}
}
export async function mountProductDetail(host:HTMLElement,options:ProductDetailOptions){
 if(!options.scope.active)return()=>{};
 const root=createRoot(host);
 root.render(<ProductDetailBoundary close={()=>{if(options.scope.active)options.close();}}><ProductDetail {...options}/></ProductDetailBoundary>);
 let disposed=false;return()=>{if(disposed)return;disposed=true;root.unmount();};
}
