import {FinderMatch,FinderProgress} from './product-finder-presentation.tsx';
import {CandidateScrollStatus,scrollCandidateEnd} from '../common/ui/candidate-scroll.tsx';
import { documentSpecOptions } from '../../../current-form/document-fit-default.ts';
import { isValidElement, cloneElement, useRef, useLayoutEffect, useState, type ReactNode, type ComponentType } from 'react';
import Select from '@arco-design/web-react/es/Select';
import type { SelectProps } from '@arco-design/web-react/es/Select';
import Trigger from '@arco-design/web-react/es/Trigger';
import { SourceControl } from '../common/ui/source-control.tsx';
import { singleCss } from '../common/ui/control-css.ts';
import type { SalesProposalSession, SalesProposalSnapshot, SalesProposalEntry } from '../../../current-form/sales-proposal.ts';
import type { CurrentFormProduct, CurrentFormSku, CurrentSalesReferenceItem } from '../../../../../../packages/application/src/current-form-ports.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { HttpQueryError } from '../../../transport/http-query.ts';
import { ProductCandidatePreview } from '../products/preview.tsx';

const ReferenceSelect=Select as unknown as ComponentType<Omit<SelectProps,'value'>&{value:SelectProps['value']|undefined}>;
export function ProposalReference(p:{session:SalesProposalSession;picker:SalesProposalSnapshot['picker'];active:boolean;label:string;placeholder?:string;selected:CurrentSalesReferenceItem|null;disabled:boolean;open:()=>void;close:()=>void;account?:boolean;recommendedId?:string;clear?:()=>void;afterSelect?:()=>void;select?:(id:string)=>Promise<boolean>;optionLabel?:(row:CurrentSalesReferenceItem)=>string;notFoundContent?:string}) {
 const picker=p.active?p.picker:null,items:CurrentSalesReferenceItem[]=(picker?.result?.items??[]).flatMap(item=>'paymentMethodId'in item?[item]:[]);
 const choices=items;
 const label=(row:CurrentSalesReferenceItem)=>p.account&&row.code&&!row.name.trimStart().startsWith(row.code)?row.code+' '+row.name:row.name;
 const displayOption=(row:CurrentSalesReferenceItem)=>p.optionLabel?p.optionLabel(row):label(row);
 const customer=picker?.kind==='customer';
 const isRecommended=(row:CurrentSalesReferenceItem)=>p.account||customer?picker?.result?.recommendationAvailability==='AVAILABLE'&&row.isRecommended===true:row.id===p.recommendedId;
 const recommended=items.filter(isRecommended),grouped=recommended.length>0;
 return <SourceControl css={singleCss}>{(portal,host)=><ReferenceSelect className="ui-flat-select" aria-label={p.label} value={p.selected?.id} allowClear={!!p.clear} {...(p.clear?{onClear:p.clear}:{})} {...(p.notFoundContent?{notFoundContent:p.notFoundContent}:{})} placeholder={p.placeholder??'请选择'+p.label} disabled={p.disabled} showSearch filterOption={false} popupVisible={p.active&&!!picker} loading={picker?.phase==='loading'} getPopupContainer={()=>portal} onFocus={event=>{
  const input=event.target;if(input instanceof HTMLInputElement){const view=input.closest<HTMLElement>('[role="combobox"]');if(view)view.tabIndex=-1;}
 }} triggerProps={{position:'bl',autoAlignPopupWidth:false,popupStyle:{width:Math.min(Math.max(host.getBoundingClientRect().width,300),Math.max(180,innerWidth-host.getBoundingClientRect().left-12))}}} renderFormat={()=> <span className="ui-single-tag">{p.selected?label(p.selected):''}</span>} onVisibleChange={visible=>{if(visible)p.open();else {const prior=p.picker;queueMicrotask(()=>{if(p.session.getSnapshot().picker===prior)p.close();});}}} onSearch={search=>p.active&&void p.session.search(search)} onChange={id=>{if(p.active&&typeof id==='string')void (p.select?p.select(id):p.session.select(id)).then(ok=>{if(ok)p.afterSelect?.();});}} onPopupScroll={target=>scrollCandidateEnd(target,()=>void p.session.loadMoreReferences())} dropdownRender={menu=><>{menu}<CandidateScrollStatus hasRows={items.length>0} phase={picker?.phase} message="读取失败" retry={()=>void p.session.retry()}/></>}>

 {grouped?[<Select.OptGroup key="recommended" label={customer?'推荐客户':p.account?'推荐':'当前用户（推荐）'}>{choices.filter(isRecommended).map(row=><Select.Option key={row.id} value={row.id}>{displayOption(row)}</Select.Option>)}</Select.OptGroup>,<Select.OptGroup key="other" label={customer?'全部客户':p.account?'全部账户':'全部人员'}>{choices.filter(x=>!isRecommended(x)).map(row=><Select.Option key={row.id} value={row.id} disabled={!items.includes(row)}>{displayOption(row)}</Select.Option>)}</Select.OptGroup>]:choices.map(row=><Select.Option key={row.id} value={row.id} disabled={!items.some(x=>x.id===row.id)}>{displayOption(row)}</Select.Option>)}
 </ReferenceSelect>}</SourceControl>;
}
export function ProposalPopup(p:{owner:string;session:SalesProposalSession;picker:NonNullable<SalesProposalSnapshot['picker']>;spec?:'color'|'fit'|'size';selection?:Pick<SalesProposalEntry,'color'|'fit'|'size'|'defaultFit'>;scope:ReadScope;productReader:ProductReadOnlyReader;denied:(error:HttpQueryError)=>void;choose:(id:string)=>void;chooseMultiple?:(ids:readonly string[])=>void}) {
 const [preview,setPreview]=useState<string|null>(null),picker=p.picker,products=(picker.result?.items??[]).flatMap(item=>'code'in item&&'retailPrice'in item?[item as CurrentFormProduct]:[]);
 const multiSize=p.spec==='size'&&!!p.chooseMultiple;
 const [pickedSizes,setPickedSizes]=useState<readonly string[]>(()=>p.selection?.size?[p.selection.size.id]:[]);
 const activeProduct=products.find(row=>row.id===preview)??products[0];
 const skus=picker.specSkus??[],groups=p.session.getSnapshot().sizeGroups.groups;
 const options: {id:string;name:string}[]=p.spec==='size'?groups.flatMap(group=>group.sizes.map(size=>({id:size.id,name:size.name}))) : p.spec?[...new Map<string,{id:string;name:string}>(documentSpecOptions(skus,p.spec,p.selection).map(row=>p.spec==='color'?[row.colorId,{id:row.colorId,name:row.colorName}]:[row.fitId,{id:row.fitId,name:row.fitName}])).values()]:[];
 const toggleSize=(id:string)=>setPickedSizes(cur=>cur.includes(id)?cur.filter(item=>item!==id):[...cur,id]);
 const confirmSizes=()=>{const ordered=options.map(option=>option.id).filter(id=>pickedSizes.includes(id));if(ordered.length)p.chooseMultiple?.(ordered);};
 const keydown=(event:React.KeyboardEvent<HTMLDivElement>)=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();p.session.closePicker();}if(multiSize&&event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();event.stopPropagation();confirmSizes();return;}if(event.key==='ArrowDown'||event.key==='ArrowUp'){const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-sale-candidate]')),index=buttons.indexOf(event.target as HTMLButtonElement);if(buttons.length){event.preventDefault();buttons[(index+(event.key==='ArrowDown'?1:buttons.length-1)+buttons.length)%buttons.length]?.focus();}}};
 return <div data-sale-picker-owner={p.owner} id={p.spec?undefined:'sale-inline-popup'} style={(p.spec?{position:'relative',width:'100%'}:{position:'relative',width:'100%','--pf-list-width':'280px'}) as React.CSSProperties} className={p.spec?'sale-spec-menu mx-spec-menu':'product-finder sale-inline-popup pf-inventory-style'} role="dialog" aria-label={p.spec?'选择'+({color:'颜色',fit:'版型',size:'尺码'}[p.spec]):'商品候选'} onKeyDown={keydown}>
 {!products.length&&picker.phase==='loading'?<p role="status">正在查找…</p>:!products.length&&picker.phase==='error'?<p role="alert">查询失败 <button className="btn" onClick={()=>void p.session.retry()}>重试</button></p>:p.spec?<><div className="mx-spec-menu-head">选择{{color:'颜色',fit:'版型',size:'尺码'}[p.spec]}{multiSize?'（可多选）':''}<span>{options.length} 项</span></div><div className="mx-spec-menu-options" role="listbox" aria-multiselectable={multiSize||undefined}>{options.map(option=>{const selected=multiSize?pickedSizes.includes(option.id):p.selection?.[p.spec!]?.id===option.id;return <button type="button" className="btn" role="option" aria-selected={selected} data-sale-candidate data-mx-spec-option={option.id} key={option.id} onClick={()=>multiSize?toggleSize(option.id):p.choose(option.id)}><span className="mx-spec-option-main">{multiSize&&<span className={'mx-spec-checkbox'+(selected?' is-checked':'')} aria-hidden>{selected?'✓':''}</span>}<span>{option.name}</span></span>{!multiSize&&selected&&<span aria-hidden>✓</span>}</button>;})}{!options.length&&<p>本组暂无可用规格</p>}</div>{multiSize&&options.length>0&&<div className="mx-spec-menu-foot"><span>已选 {pickedSizes.length} 项</span><button type="button" className="btn primary mx-spec-confirm" disabled={!pickedSizes.length} onClick={confirmSizes}>确定</button></div>}</>:<div className="pf-layout"><div className="pf-results"><div className="pf-list" role="listbox" onScroll={e=>scrollCandidateEnd(e.currentTarget,()=>void p.session.loadMoreProducts())}><div className="pf-heading"><span>商品款号</span><span>商品名称</span></div>{products.map(row=><button type="button" data-sale-candidate data-finder-option={row.id} data-inline-option={row.id} key={row.id} role="option" aria-selected={activeProduct?.id===row.id} onMouseEnter={()=>setPreview(row.id)} onFocus={()=>setPreview(row.id)} onMouseDown={e=>e.preventDefault()} onClick={()=>p.choose(row.id)}><strong title={row.code}><FinderMatch text={row.code} search={picker.search}/></strong><span title={row.name}>{row.name}</span></button>)}{!products.length&&<p>没有匹配结果，请继续输入</p>}</div><FinderProgress loaded={products.length} total={picker.result?.exactTotal??0n} phase={picker.phase} retry={()=>void p.session.retry()}/></div>{activeProduct&&<aside className="pf-preview"><ProductCandidatePreview key={activeProduct.id} productId={activeProduct.id} reader={p.productReader} scope={p.scope} portal={document.body} interactionOwner={p.owner} onAccessFailure={p.denied}/></aside>}</div>}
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
  else if(event.key==='Enter'&&!event.ctrlKey&&!event.metaKey&&options.includes(event.target as HTMLButtonElement)){event.preventDefault();event.stopPropagation();(event.target as HTMLButtonElement).click();}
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
