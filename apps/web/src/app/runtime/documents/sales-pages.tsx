import { HttpQueryError, type HttpQueryOptions } from '../../../transport/index.ts';
import { LatestQuery, type ReadScope } from '../../../loading/index.ts';
import { emptySalesFilter, isCurrentPureReturn, salesHallLabel, salesStatusLabels, isCurrentPureReturnListRow, pageFacts, salesCount, salesMoney, salesParameters, createSalesHttpReader, type SalesDetailDto, type SalesReferenceReader, type SalesFilterDraft, type SalesQueryPageSize, type SalesHistoryReader, type SalesListQuery } from '../../../sales/index.ts';
import type { ProductReadOnlyReader } from '../../../inventory/index.ts';
import type { AuthenticationPrincipal } from '../../../authentication/index.ts';
import { SalesNewDocumentSession, type SalesExistingDocumentSession } from '../../../current-form/documents.ts';
import { salesProposalMoney, SalesProposalSession, salesProposalMoneyInputDisplay, salesProposalHasMixedQuantities, mixedSalesDiscountNotice, salesProposalLineSelection, salesProposalPriceDisplay, salesProposalNeedsZeroConfirmation, type SalesProposalSnapshot, type SalesProposalEntry, type SalesProposalLine } from '../../../current-form/sales-proposal.ts';
import { salesInputMoney, createSalesCommandHttpClient, SalesEditorSession } from '../../../sales/commands/index.ts';
import { entityId } from '../../../../../../packages/domain/src/index.ts';
import { DocumentHistoryDialog, DocumentDetailFooter, DocumentDetailSummary, SaleDialog, FullCategoryTags, SourceDate, SourceSingle, ProposalReference, ProposalPopup, ProposalTrigger, documentDateOrderMessage, CategoryTags, renderSalesTotalsSummary, useDocumentListTotals, documentRowKey, SalesReferenceFilter, SourceMulti, DocumentDetailBack, submitDisplayedSalesAction, createOrdinaryListReader, loadDocumentOutputActions, DocumentWriteRecovery, useDocumentListState, type NormalSalesRow, type OrdinarySalesPage, type NormalSalesPage } from './shared.tsx';
import { HistoricalHallNote } from '../../../sales/historical-hall-note.tsx';
import { useEffect, useState, useRef, useSyncExternalStore, useId, useLayoutEffect, type ReactNode } from 'react';
import { ConfirmDialog, ExpandCaret, Pagination, AsyncLeaf, unsavedChanges } from '../common/ui.tsx';
import { flushSync } from 'react-dom';
import { salesBusinessMode, isLegacyExchangeSale, createCurrentFormHttpReader } from '../../../current-form/shared.ts';
import { salesDocumentOutput } from '../../../components/document-output-contracts.ts';
import { SalesHallReassignment } from '../../../current-form/sales-hall-reassignment.tsx';
import type { DocumentResponsibleStaffCapability } from '../../../application/contracts.ts';
import type { ReplicaSession } from '../common/core.ts';
import { createRoot } from 'react-dom/client';

export interface Options {http:HttpQueryOptions;historyRevision:boolean;newRequestKey:()=>string;principal:AuthenticationPrincipal;session:ReplicaSalesSession;scope:ReadScope;references:SalesReferenceReader;productReader:ProductReadOnlyReader;view:SalesListViewState;manualCreate:boolean;existingEdit:boolean;denied:(error:HttpQueryError)=>void;navigate:(route:string)=>void;onCommitted:()=>void;onDiscarded:()=>void;viewProduct?:(product:{id:string;label:string})=>void}
export interface SalesListViewState { draft:SalesFilterDraft; applied:SalesFilterDraft; size:SalesQueryPageSize;requested?:{sequence:number;draft:SalesFilterDraft};more:boolean; scrollTop:number;scrollLeft:number;reload:boolean }
export const newSalesListViewState=():SalesListViewState=>({draft:emptySalesFilter(),applied:emptySalesFilter(),size:20,more:false,scrollTop:0,scrollLeft:0,reload:false});
export function salesPaymentSummary(money:ReturnType<typeof salesProposalMoney>):string {
 if(!money)return '';
 if(money.settledMinor===null||money.differenceMinor===null)return '收退款资料未完整或金额无效，已收／已退金额暂无法计算。';
 const settled=BigInt(money.settledMinor),difference=BigInt(money.differenceMinor),net=BigInt(money.netDueMinor),abs=(value:bigint)=>salesInputMoney((value<0n?-value:value).toString());
 const paid=(settled<0n?'已退':'已收')+' ¥'+abs(settled);
 if(difference===0n)return paid+' · 已结清';
 const label=net<0n?(difference<0n?'未退':'超退'):(difference>0n?'未收':'超收');
 return paid+' · '+label+' ¥'+abs(difference);
}
export function unchangedSalesCategorySummary(detail:SalesDetailDto|undefined,state:Pick<SalesProposalSnapshot,'draft'|'entries'|'lineEdit'>){
 const summary=detail?.categorySummary;
 if(!detail||detail.stockBasis!=='RUNTIME_LEDGER'||detail.document.header.businessType!=='SALE'||state.draft.businessType!=='SALE'||
   !summary||summary.basis!=='CURRENT'||summary.metric!=='QUANTITY'||summary.hasMore||summary.categoryCount!==String(summary.items.length))return undefined;
 if(Object.values(state.entries).some(entries=>entries.some(row=>row.product||row.sku||row.color||row.fit||row.size)))return undefined;
 const saved=new Map<string,SalesDetailDto['document']['lines'][number]>(detail.document.lines.map(line=>[line.id,line]));
 if(saved.size!==detail.document.lines.length||saved.size!==state.draft.lines.length)return undefined;
 const edit=state.lineEdit;
 if(edit&&!state.draft.lines.some(row=>row===edit.original&&row.key===edit.key))return undefined;
 for(const row of state.draft.lines){
  const original=saved.get(row.key);
  if(!original||original.isCurrent!==true||original.isGift===null||row.sourceLine?.id!==original.id||row.sourceLine.skuId!==original.skuId||
    row.sku?.id!==original.skuId||row.sku.productId!==row.product.id||row.quantity!==original.quantity||row.isGift!==original.isGift)return undefined;
  if(edit?.key===row.key&&(!edit.sku||edit.sku.id!==original.skuId||edit.sku.productId!==row.sku.productId||edit.product.id!==row.product.id||
    edit.color?.id!==row.sku.colorId||edit.fit?.id!==row.sku.fitId||edit.size?.id!==row.sku.sizeId||
    edit.quantity!==original.quantity||edit.isGift!==original.isGift))return undefined;
  saved.delete(row.key);
 }
 return summary;
}

export function salesQuantitySummary(rows:readonly {readonly quantity:string;readonly isGift:boolean|null}[]|null){
 if(rows===null||rows.some(row=>row.isGift===null))return null;let quantity=0n,giftQuantity=0n,incoming=0n,outgoing=0n;
 for(const row of rows){if(!/^-?\d{1,100}$/.test(row.quantity))return null;const q=BigInt(row.quantity);quantity+=q;if(row.isGift)giftQuantity+=q;else if(q<0n)incoming-=q;else outgoing+=q;}
 return {quantity:String(quantity),giftQuantity:String(giftQuantity),incoming:String(incoming),outgoing:String(outgoing)};
}
export function salesExchangeSummary(netDue:string|null|undefined){
 if(netDue==null||! /^-?\d{1,100}$/.test(netDue))return '差额 —';
 const value=BigInt(netDue);return (value<0n?'应退':value>0n?'应收':'差额')+' ¥'+salesInputMoney(String(value<0n?-value:value));
}

export function salesDraftCategories(rows:readonly {readonly quantity:string;readonly isGift:boolean|null;readonly product:{readonly id:string;readonly category?:{readonly id:string;readonly label:string|null}}}[]|null){
 if(salesQuantitySummary(rows)===null||rows===null)return undefined;
 const groups=new Map<string|null,{categoryId:string|null;categoryName:string|null;value:bigint}>();
 for(const row of rows){if(row.isGift)continue;const categoryId=row.product.category?.id??null,categoryName=row.product.category?.label??null,previous=groups.get(categoryId);if(previous&&previous.categoryName!==categoryName)return undefined;groups.set(categoryId,{categoryId,categoryName,value:(previous?.value??0n)+BigInt(row.quantity)});}
 const items=[...groups.values()].filter(row=>row.value!==0n).map(row=>({...row,value:String(row.value)}));
 return {basis:'CURRENT' as const,metric:'QUANTITY' as const,categoryCount:String(items.length),items,hasMore:false};
}

export function salesSignedFlowSummary(rows: readonly { readonly quantity: string }[]) {
 let sold=0n,returned=0n;
 for (const row of rows) { if (!/^-?[1-9]\d{0,18}$/.test(row.quantity)) return null; const q=BigInt(row.quantity); if(q<0n)returned-=q;else sold+=q; }
 return {sold:String(sold),returned:String(returned),net:String(sold-returned)};
}
export function SalesHistory(p: { scope: ReadScope; id: string; reader: SalesHistoryReader; close: () => void; denied: (e: HttpQueryError) => void }) {
  return <DocumentHistoryDialog scope={p.scope} title="销货单操作历史" intro="仅显示本系统已记录的保存、审核、弃审和作废；旧系统操作记录未必保留。" readPage={read => p.reader.readHistory({ ...read, parameters: { salesId: entityId('sales', p.id), page: read.parameters, pageSize: 20 } })} close={p.close} denied={p.denied} />;
}
export function SalesReadBody(p:{detail:SalesDetailDto;deferHistoricalHall?:boolean;actions:React.ReactNode;backAction?:React.ReactNode;title?:string;dateControl?:React.ReactNode;noteControl?:React.ReactNode;viewSku?:(skuId:string,label:string)=>void}){
 const {document:d,referenceNames:n}=p.detail,h=d.header,money=salesInputMoney;
 const [specification,setSpecification]=useState<{label:string;value:string}|null>(null);
 useEffect(()=>setSpecification(null),[h.id,h.version]);
 const spec=(_label:string,value:string|null)=>value==null?<span className="sale-read-spec-value">—</span>:<span className="sale-read-spec-value" title={value}>{value}</span>;
 const units=d.lines.every((line):line is typeof line&{readonly isGift:boolean}=>line.isGift!==null)?salesQuantitySummary(d.lines):null;
 const signedFlow=h.businessType==='SALE'&&d.lines.some(row=>row.quantity.startsWith('-'))?salesSignedFlowSummary(d.lines):null;
 const pureReturn=isCurrentPureReturn(p.detail);
 const quantity=d.lines.reduce((sum,line)=>sum+BigInt(line.quantity),0n).toString();
 const settled=d.settlements.reduce((sum,row)=>sum+(row.direction==='RECEIVE'?1n:-1n)*BigInt(row.amount),0n),difference=BigInt(h.netDue)-settled;
 const paymentSummary=p.detail.stockBasis==='CUTOFF_HISTORY'&&!d.settlements.length?'收退款资料缺失':salesPaymentSummary({grossMinor:h.grossAmount,netDueMinor:h.netDue,orderDiscountMinor:h.orderDiscount,settledMinor:String(settled),differenceMinor:String(difference),balanced:difference===0n});
 const fields:[string,React.ReactNode][]=[['单据日期',p.dateControl??h.businessDate],['业务类型',h.businessType==='SALE'?'销售':pureReturn?'退货':'退货/换货'],['营业厅',salesHallLabel(n.hallName,h.hallId,p.deferHistoricalHall?undefined:p.detail.historicalHallEvidence,!p.deferHistoricalHall&&p.detail.stockBasis==='CUTOFF_HISTORY',p.detail.historicalHallDiffersFromCurrent)],['营业员',n.salespersonName],['客户',n.customerName],['出库仓',n.warehouseName],['单号',h.number],['整单优惠 / 抹零','¥'+money(h.orderDiscount)],['应结金额','¥'+money(h.netDue)]];
 return <section className="tc-workbench tc-editor sale-workbench sale-editor sale-detail-workbench"><div className="tc-head sale-head">{p.backAction}<h1>{p.title??'查看销货单'}</h1><span className="tc-status" data-document-status={h.status==='DRAFT'?'pending':h.status==='APPROVED'?'effective':'void'}>{salesStatusLabels[h.status]}</span><span className="sale-muted">{h.status==='APPROVED'?'已审核，修改前请先弃审':'· 已保存'}</span><div className="actions">{p.actions}</div></div><div className="tc-doc-header sale-doc-header"><div className="tc-gold-doc-fields sale-doc-fields">{fields.map(([label,value])=>{
   const formerlyRequired=['单据日期','业务类型','营业厅','营业员','客户','出库仓'].includes(label);
   if(h.status==='APPROVED'&&(formerlyRequired||label==='单号'||label==='整单优惠 / 抹零'||label==='应结金额'))return <div className="tc-gold-field" key={label}><span className="sale-field-label">{label}</span><strong className="tc-doc-number-value">{value??'—'}</strong></div>;
   const selectionValue=typeof value==='string'&&!!value&&formerlyRequired&&label!=='单据日期';
   return <div className="tc-gold-field" key={label}><span className="sale-field-label">{label}</span><span className={'sale-read-value'+(selectionValue?' sale-read-selection':'')}>{selectionValue?<span className="sale-read-selection-tag" title={value}>{value}</span>:value??'—'}</span></div>;
  })}<div className="tc-gold-field sale-payment-field"><span className="sale-field-label">{pureReturn?'退款':'收款'}</span><div className="sale-payment-rows">{d.settlements.map(row=>{const name=p.detail.settlementNames.find(name=>name.settlementId===row.id);return <div className="sale-payment-read" key={row.id}><span>{name?.methodNameSnapshot??'—'}</span><span>{name?.accountNameSnapshot??'—'}</span><strong>{row.direction==='REFUND'?'-':''}¥{money(row.amount)}</strong></div>;})}</div></div></div></div>{!p.deferHistoricalHall&&<HistoricalHallNote evidence={p.detail.historicalHallEvidence} differsFromCurrent={p.detail.historicalHallDiffersFromCurrent}/>}<label className="sale-note-row"><span className="sale-field-label">备注</span>{p.noteControl??<span className="sale-note-read">{h.note ?? ''}</span>}</label>{['unified'].map(direction=>{const lines=d.lines;return <section className="sale-entry-section" data-business-section={direction.toLowerCase()} key={direction}><div className="tc-section-head sale-section-head"><strong>商品明细</strong></div><div className="sale-lines" id="sale-lines"><table className="sale-lines-table"><colgroup>{[270,100,122,84,80,95,90,108,99,142].map((width,index)=><col key={index} style={{width}}/>)}</colgroup><thead><tr>{['款号／商品名称','颜色','版型','尺码','数量','参考零售价','折扣','成交单价','金额','操作'].map(label=><th key={label} className={label==='操作'?'ui-action-cell':undefined}>{label}</th>)}</tr></thead><tbody>{lines.map(row=><tr key={row.id}><td><strong>{row.snapshot.productCode??'—'}</strong><span className="sale-entry-name">{row.snapshot.productName??'—'}</span></td><td>{spec('颜色',row.snapshot.colorName)}</td><td>{spec('版型',row.snapshot.fitName)}</td><td>{spec('尺码',row.snapshot.sizeName)}</td><td><span className={row.quantity.startsWith('-')?'negative':undefined}>{row.quantity.startsWith('-')?(pureReturn?'退货 ':'退回 '):signedFlow?'卖出 ':h.businessType==='SALE'?'':'换出 '}{row.quantity}</span></td><td>{row.referencePrice==null?'':money(row.referencePrice)}</td><td>{row.discountTenths==null?'':String(row.discountTenths/10)+'折'}</td><td>{money(row.dealPrice)}</td><td>{money(row.lineAmount)}</td><td className="ui-action-cell"><div className="tc-row-actions sale-row-actions"><button type="button" className="btn sale-link" data-document-product disabled={!p.viewSku||h.hallId===null} onClick={()=>p.viewSku?.(row.skuId,[row.snapshot.productCode,row.snapshot.productName].map(value=>value??'未记录').join(' '))}>查看</button>{row.isGift===true&&<span className="sale-gift">赠品</span>}{row.isGift===null&&<span className="sale-gift">赠品状态未记录</span>}</div></td></tr>)}</tbody></table></div></section>;})}<DocumentDetailFooter className="sale-summary">{h.businessType==='SALE'?<><DocumentDetailSummary className="sale-summary-detail" styles={p.detail.productSummary?.productCount??'—'} quantity={quantity}>{signedFlow&&<span>卖出 {signedFlow.sold}件 · 退回 {signedFlow.returned}件 · 净 {signedFlow.net}件（含赠品）</span>}{!units&&<span>赠品数量未记录</span>}{units&&units.giftQuantity!=='0'&&<span>其中赠品{units.giftQuantity}件</span>}<FullCategoryTags summary={p.detail.categorySummary}/></DocumentDetailSummary><div className="sale-summary-primary sale-summary-financial"><strong>销售金额 ¥{money(h.grossAmount)}</strong><strong>优惠 ¥{money(h.orderDiscount)}</strong><strong>应结 ¥{money(h.netDue)}</strong><strong>{paymentSummary}</strong></div></>:<div className="sale-summary-primary"><strong>{pureReturn?'退货':'退回'} {units?.incoming??'—'}件</strong>{!pureReturn&&<strong>换出 {units?.outgoing??'—'}件</strong>}<strong>{salesExchangeSummary(h.netDue)}</strong><strong>{paymentSummary}</strong></div>}</DocumentDetailFooter>{specification&&<SaleDialog className="sale-read-spec-dialog" title={specification.label+'完整内容'} close={()=>setSpecification(null)}><p className="sale-read-spec-full-value">{specification.value}</p></SaleDialog>}</section>;
}
export function WriteRecovery(p:{session:ReplicaSalesSession;committed:()=>void}) {
 const editor=p.session.editor,state=useSyncExternalStore(editor.subscribe,editor.getSnapshot,editor.getSnapshot),write=state.command.write;
 return <DocumentWriteRecovery phase={write.phase} requestKey={write.command?.requestKey??null} notice={state.command.notice} checkReceipt={()=>editor.commands.checkReceipt()} replayOriginal={()=>editor.commands.replayOriginal()} cancelWaiting={()=>editor.commands.cancelWaiting()} onCommitted={()=>{if(editor.getSnapshot().command.write.phase==='committed')p.committed();}}/>;
}
type Direction='IN'|'OUT';
type Spec='color'|'fit'|'size';
type Target={key:string;direction:Direction;spec:Spec|null;line:boolean};
const widths=[270,100,122,84,80,95,90,108,99,142];
const labels=['款号／商品名称','颜色','版型','尺码','数量','参考零售价','折扣','成交单价','金额','操作'];
const specLabels={color:'颜色',fit:'版型',size:'尺码'};
export function SalesProposalForm(p:{session:SalesProposalSession;scope:ReadScope;productReader:ProductReadOnlyReader;denied:(error:HttpQueryError)=>void;actions:ReactNode;backAction?:ReactNode;number?:string;savedCategoryDetail?:SalesDetailDto;busy:boolean;notice?:string|null;viewProduct?:(product:{id:string;label:string})=>void;currentEmployeeId?:string;businessChoice?:'SALE'|'RETURN_EXCHANGE'|null;chooseBusiness?:(value:'SALE'|'RETURN_EXCHANGE'|null)=>void;onSalespersonIntent?:()=>void}) {
 const session=p.session,state=useSyncExternalStore(session.subscribe,session.getSnapshot,session.getSnapshot),d=state.draft;
 const inlineScan=useRef<ReturnType<SalesProposalSession['createScanner']>|null>(null);
 const [inlineScanNote,setInlineScanNote]=useState(''),[inlineScanKey,setInlineScanKey]=useState<string|null>(null);
 useEffect(()=>()=>{inlineScan.current?.dispose();inlineScan.current=null;},[session]);
 const [reference,setReference]=useState(''),[target,setTarget]=useState<Target|null>(null);
 const [activeRow,setActiveRow]=useState<string|null>(null),form=useRef<HTMLElement>(null),formId=useId();
 const pendingFocus=useRef<{row:HTMLTableRowElement;field:Spec|null;origin:Element|null}>(null);
 const pickerOwner=(key:string)=>formId+':'+key;
 const focusAfterEdit=(button:HTMLButtonElement,field:Spec|null)=>{
  const row=button.closest('tr');
  if(row)pendingFocus.current={row,field,origin:row.ownerDocument.activeElement};
 };
 useLayoutEffect(()=>{
  const pending=pendingFocus.current;
  if(!pending)return;
  pendingFocus.current=null;
  const {row,field,origin}=pending,doc=row.ownerDocument;
  if(!p.scope.active||!row.isConnected||(doc.activeElement!==origin&&doc.activeElement!==doc.body))return;
  const control=row.querySelector<HTMLElement>(field?'[data-sale-edit-field="'+field+'"]':'input.sale-product-input');
  control?.focus({preventScroll:true});
  if(control instanceof HTMLInputElement)control.select();
 });
 const warehouseRead=useRef(0),warehouseBusy=useRef(p.busy);warehouseBusy.current=p.busy;
 useEffect(()=>()=>{warehouseRead.current++;},[session]);
 const [paymentNotice,setPaymentNotice]=useState(''),[focusedDiscount,setFocusedDiscount]=useState(false);
 const [lineQuery,setLineQuery]=useState<{key:string;value:string}|null>(null);
 const [confirm,setConfirm]=useState<{text:string;title:string;apply:()=>void}|null>(null);
 const [undoLine,setUndoLine]=useState<{line:SalesProposalLine;index:number;expectedDraft:SalesProposalSnapshot['draft'];label:string}|null>(null);
 useEffect(()=>{if(!undoLine)return;const timer=window.setTimeout(()=>setUndoLine(null),5000);return()=>window.clearTimeout(timer);},[undoLine]);
 useEffect(()=>{if(!undoLine)return;if(p.busy||state.lineEdit||state.draft!==undoLine.expectedDraft)setUndoLine(null);},[p.busy,state.lineEdit,state.draft,undoLine]);
 useEffect(()=>{setUndoLine(null);},[session]);
 const mode=salesBusinessMode(d.businessType),exchange=mode==='RETURN_EXCHANGE'||session.preservesHistoricalSale,section:Direction=exchange?'IN':'OUT';
 const pricing=[...d.lines.map(row=>state.lineEdit?.original===row?state.lineEdit:row),
  ...Object.values(state.entries).flat().sort((a,b)=>(a.order??0)-(b.order??0)).flatMap(entry=>entry.product?[{...entry,product:entry.product}]:[])];
 const mixedDiscountBlocked=!session.allowsSignedSaleRows&&salesProposalHasMixedQuantities(pricing);
 const units=salesQuantitySummary(pricing),money=salesProposalMoney({...d,lines:pricing});
 const display=(minor:string|null|undefined,prefix='')=>minor==null?'':prefix+salesInputMoney(minor);
 const focusDiscount=(event:React.FocusEvent<HTMLInputElement>)=>{
  const input=event.currentTarget,shown=input.value;
  flushSync(()=>setFocusedDiscount(true));
  if(input.value!==shown)input.setSelectionRange(0,input.value.length);
 };
 const close=()=>{warehouseRead.current++;session.closePicker();setReference('');setTarget(null);};
 useLayoutEffect(()=>{
  const element=form.current;
  if(p.number||activeRow===null||!element)return;
  const doc=element.ownerDocument,owner=pickerOwner(activeRow);
  const leave=(event:Event)=>{
   const path=event.composedPath();
   const row=path.find(node=>node instanceof HTMLElement&&node.dataset.entryRow===activeRow&&element.contains(node));
   const picker=path.some(node=>node instanceof HTMLElement&&node.dataset.salePickerOwner===owner);
   if(row||picker)return;
   setActiveRow(current=>current===activeRow?null:current);
   if(target?.key===activeRow){
    if(session.getSnapshot().picker)close();
    else setTarget(null);
   }
  };
  doc.addEventListener('pointerdown',leave,true);
  doc.addEventListener('focusin',leave,true);
  return()=>{doc.removeEventListener('pointerdown',leave,true);doc.removeEventListener('focusin',leave,true);};
 },[activeRow,p.number,session,target?.key]);
 const productKeys=(event:React.KeyboardEvent<HTMLInputElement>,entry?:SalesProposalEntry,direction?:Direction)=>{
  if(event.nativeEvent.isComposing||event.keyCode===229)return;
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();inlineScan.current?.dispose();inlineScan.current=null;setInlineScanKey(null);setInlineScanNote('');close();return;}
  const input=event.currentTarget,options=()=>input.ownerDocument.querySelectorAll<HTMLButtonElement>('#sale-inline-popup [data-sale-candidate]');
  if(event.key==='Enter'&&entry&&!entry.product&&direction&&session.canScan&&input.value.trim()&&!session.preservesHistoricalSale){
   event.preventDefault();
   if(inlineScan.current){setInlineScanNote('还在核对上一条，完成后再扫码。');return;}
   const raw=input.value,controller=session.createScanner(direction,entry.key);inlineScan.current=controller;
   setInlineScanKey(entry.key);setInlineScanNote('正在核对条码…');
   const readySearch=()=>{const picker=session.getSnapshot().picker;return picker?.kind==='product'&&picker.search===raw&&picker.phase==='ready'?picker:null;};
   void controller.scan(raw).then(async ok=>{
    if(inlineScan.current!==controller||!p.scope.active)return;
    const result=controller.getSnapshot();
    if(ok){setInlineScanNote(result.message);close();return;}
    if(input.value!==raw||!input.isConnected||document.activeElement!==input){setInlineScanNote('');return;}
    if(result.phase!=='not-found'){setInlineScanNote(result.message);return;}
    for(let i=0;i<8&&!readySearch()&&session.getSnapshot().picker?.phase==='loading';i++){
     await new Promise<void>(done=>setTimeout(done,75));
     if(inlineScan.current!==controller||!p.scope.active||input.value!==raw||document.activeElement!==input)return;
    }
    const current=readySearch(),items=current?.result?.items,term=raw.trim().toLowerCase();
    const isManualMatch=items?.length===1&&items.some(item=>'code'in item&&[item.code,item.name].some(value=>value?.toLowerCase().includes(term)));
    if(isManualMatch){setInlineScanNote('');void session.select(items[0]!.id);}
    else setInlineScanNote('没找到这个条码。也可以按款号或名称选商品。');
   }).finally(()=>{if(inlineScan.current===controller){inlineScan.current=null;setInlineScanKey(null);}controller.dispose();});
   return;
  }
  const candidates=options();
  if(event.key==='Enter'&&candidates.length===1){event.preventDefault();candidates[0]?.click();}
  else if((event.key==='ArrowDown'||event.key==='ArrowUp')&&candidates.length){event.preventDefault();candidates[event.key==='ArrowDown'?0:candidates.length-1]?.focus();}
 };
 const linkWarehouse=async()=>{
  const hall=session.getSnapshot().draft.hall;
  if(p.number||p.busy||!p.scope.active||!hall||session.getSnapshot().draft.warehouse)return;
  const attempt=++warehouseRead.current;
  await session.openPicker('warehouse');
  const next=session.getSnapshot(),picker=next.picker;
  if(attempt!==warehouseRead.current||warehouseBusy.current||!p.scope.active||next.disposed||next.draft.hall?.id!==hall.id||next.draft.warehouse||picker?.kind!=='warehouse'||picker.phase!=='ready')return;
  const recommended=picker.result?.recommendationAvailability==='AVAILABLE'?(picker.result.items??[]).filter(row=>'isRecommended'in row&&row.isRecommended===true):[];
  if(recommended.length===1&&'hallId'in recommended[0]!&&recommended[0]!.hallId===hall.id)await session.select(recommended[0]!.id);
  else session.closePicker();
 };
 const pick=(key:string,kind:'hall'|'salesperson'|'customer'|'warehouse')=><ProposalReference session={session} picker={state.picker} active={reference===key&&!p.busy&&p.scope.active&&(kind==='hall'||kind==='salesperson'||!!d.hall)} label={{hall:'营业厅',salesperson:'营业员',customer:'客户',warehouse:'出库仓'}[kind]} selected={d[kind]} disabled={p.busy||!p.scope.active} clear={()=>{warehouseRead.current++;if(kind==='salesperson')p.onSalespersonIntent?.();session.clearReference(kind);}} {...(kind==='salesperson'&&p.currentEmployeeId?{recommendedId:p.currentEmployeeId}:{})} {...(kind==='hall'?{afterSelect:()=>{setReference('');void linkWarehouse();},select:async(id:string)=>{if(!session.hallChangeRequiresReset(id))return session.select(id);const apply=session.prepareHallChange(id);if(!apply)return false;setReference('');setConfirm({title:'切换营业厅吗？',text:'切换后，要重新选客户、营业员、仓库和商品。收退款和优惠会清空，日期、业务类型和备注会保留。',apply:()=>{if(apply()){close();void linkWarehouse();}}});return false;}}:{})} open={()=>{warehouseRead.current++;if(kind==='salesperson')p.onSalespersonIntent?.();setReference(key);setTarget(null);void session.openPicker(kind);}} close={close}/>;
 const focusDealPrice=(rowKey:string)=>{
  requestAnimationFrame(()=>{
   if(!p.scope.active)return;
   const tr=form.current?.querySelector<HTMLTableRowElement>(`tr[data-entry-row="${CSS.escape(rowKey)}"]`);
   const priceInput=tr?.querySelector<HTMLInputElement>('input[aria-label="本行成交单价"]');
   if(priceInput&&!priceInput.disabled){priceInput.focus({preventScroll:true});priceInput.select();}
  });
 };
 const open=(next:Target)=>{if(!p.number){setActiveRow(next.key);if(!next.line&&!next.spec)session.finalizeEntriesBefore(next.direction,next.key);}setTarget(next);setReference('');if(next.line)void session.openLinePicker(next.key,next.spec?'sku':'product');else void session.openEntryPicker(next.direction,next.spec?'sku':'product',next.key);};
 const popup=(next:Target,selection:Pick<SalesProposalEntry,'color'|'fit'|'size'|'defaultFit'>)=><ProposalTrigger visible={target?.key===next.key&&target.spec===next.spec&&target.line===next.line&&!!state.picker} close={close} {...(next.spec?{spec:true}:{})} popup={()=>state.picker?<ProposalPopup owner={pickerOwner(next.key)} session={session} picker={state.picker} {...(next.spec?{spec:next.spec,selection}:{})} scope={p.scope} productReader={p.productReader} denied={p.denied} choose={id=>{if(next.spec){const res=session.selectSpecWithAutoComplete(next.spec,id);if(res.completed)focusDealPrice(next.key);}else {setLineQuery(null);void session.selectProductWithAutoSpecs(id).then(res=>{if(res.completed)focusDealPrice(next.key);});}}}/>:<></>}><button type="button" className={'mx-spec-picker'+(next.spec&&selection[next.spec]?' has-value':'')} aria-haspopup="listbox" aria-expanded={target?.key===next.key&&target.spec===next.spec&&!!state.picker} disabled={p.busy} data-sale-edit-field={next.spec??undefined} aria-label={next.spec?specLabels[next.spec]:'选择商品'} onClick={()=>{if(target?.key===next.key&&target.spec===next.spec&&target.line===next.line&&state.picker)close();else open(next);}}><span>{next.spec?(selection[next.spec]?.name??{color:'颜色',fit:'版型',size:'尺码'}[next.spec]): '改选商品'}</span><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4"/></svg></button></ProposalTrigger>;
 const zero=(apply:()=>void)=>setConfirm({title:'按 0 元录入吗？',text:'这条明细的单价是 0 元，不算赠品，审核时仍会计入库存变动。',apply});
 const lineAmount=(row:Pick<SalesProposalLine,'product'|'quantity'|'dealPrice'|'pricingRule'|'discount'|'isGift'|'zeroConfirmed'>)=>salesProposalMoney({...d,orderDiscount:'0.00',settlements:[],lines:[{...row,key:'display'}]})?.grossMinor;
 const row=(originalEntry:SalesProposalEntry|SalesProposalLine,direction:Direction,line:boolean)=>{
  const editing=line&&state.lineEdit?.key===originalEntry.key?state.lineEdit:null;
  const entry=editing?{...editing,key:originalEntry.key,order:null,query:editing.product.code}:originalEntry;
  const product=entry.product,selection=editing??(line?salesProposalLineSelection(entry as SalesProposalLine):entry as SalesProposalEntry);
  const update=(patch:Partial<Pick<SalesProposalEntry,'quantity'|'dealPrice'|'pricingRule'|'discount'|'isGift'|'zeroConfirmed'>>)=>editing?session.updateLineEdit(patch):line?session.updateLine(entry.key,patch):session.updateEntry(direction,patch,entry.key);
  const visiblePrice=product?salesProposalPriceDisplay({...entry,product}):{dealPrice:entry.dealPrice,discount:entry.discount};
  const choosing=(spec:Spec)=>popup({key:entry.key,direction,spec,line},selection);
  const compactIdentity=!!product&&!editing&&(line||(!p.number&&activeRow!==entry.key));
  const editIdentity=(label:string,value:ReactNode,current:string|undefined,activate:(event:React.MouseEvent<HTMLButtonElement>)=>void,badge?:ReactNode)=>{
   const action='修改'+label+' '+product?.code,labelId=formId+'-'+entry.key+'-'+label+'-compact-label';
   return <button type="button" className="mx-spec-edit sale-identity-trigger" aria-label={action} aria-labelledby={labelId} disabled={p.busy||!!state.lineEdit||!p.scope.active} onClick={activate}><span id={labelId} hidden>{action}，当前：{current??'未选择'}</span><span className="mx-spec-edit-value">{value}</span>{badge}<span className="mx-spec-edit-mark" aria-hidden="true">改</span></button>;
  };
  const editProduct=(event:React.MouseEvent<HTMLButtonElement>)=>{
   if(line&&!session.beginLineEdit(entry.key))return;
   setTarget(null);setLineQuery(null);
   focusAfterEdit(event.currentTarget,null);
   if(!line)setActiveRow(entry.key);
  };
  const editSpec=(spec:Spec,event:React.MouseEvent<HTMLButtonElement>)=>{
   if(line&&!session.beginLineEdit(entry.key))return;
   focusAfterEdit(event.currentTarget,spec);
   open({key:entry.key,direction,spec,line});
  };
  const giftBadge=entry.isGift===true?<span className="sale-gift">赠品</span>:entry.isGift===null?<span className="sale-gift">赠品状态未记录</span>:null;
  const compactProduct=compactIdentity?editIdentity("商品",<><strong className="sale-product-code" title={product?.code}>{product?.code}</strong><span className="sale-entry-name" title={product?.name}>{product?.name}</span></>,product?.name,editProduct,giftBadge):null;
  return <tr className={editing?"sale-identity-edit mx-replacing mx-inline-replacement":"sale-entry-row"} data-entry-row={entry.key} data-sale-compact-identity={compactIdentity?true:undefined} key={entry.key}><td><div className={"sale-product-layout"+(!line&&product&&!p.number&&!compactIdentity?" sale-product-layout-inline":"")}>{compactProduct??(line?(editing?<><ProposalTrigger visible={target?.key===entry.key&&!target.spec&&!!state.picker} close={close} popup={()=>state.picker?<ProposalPopup owner={pickerOwner(entry.key)} session={session} picker={state.picker} scope={p.scope} productReader={p.productReader} denied={p.denied} choose={id=>{setLineQuery(null);void session.selectProductWithAutoSpecs(id).then(res=>{if(res.completed)focusDealPrice(entry.key);});}}/>:<></>}><input className="sale-product-input" onKeyDown={productKeys} aria-label="修改商品款号 / 名称 / 条码" autoComplete="off" value={lineQuery?.key===entry.key?lineQuery.value:product?.code??''} onFocus={()=>{if(session.getSnapshot().lineEdit?.key===entry.key)open({key:entry.key,direction,spec:null,line:true});}} onChange={e=>{const raw=e.target.value;setLineQuery({key:entry.key,value:raw});open({key:entry.key,direction,spec:null,line:true});void session.search(raw);}}/></ProposalTrigger><small className="mx-original-hint">原：{editing.original.product.code} / {salesProposalLineSelection(editing.original).color?.name} / {salesProposalLineSelection(editing.original).fit?.name} / {salesProposalLineSelection(editing.original).size?.name} · {editing.original.quantity}件</small></>:<><button type="button" className="sale-product-input btn sale-product-identity" disabled={p.busy} onClick={editProduct}><span className="sale-product-code" title={product?.code}>{product?.code}</span></button><span className="sale-entry-name" title={product?.name}>{product?.name}</span></>):<ProposalTrigger visible={target?.key===entry.key&&!target.spec&&!!state.picker} close={close} popup={()=>state.picker?<ProposalPopup owner={pickerOwner(entry.key)} session={session} picker={state.picker} scope={p.scope} productReader={p.productReader} denied={p.denied} choose={id=>void session.selectProductWithAutoSpecs(id).then(res=>{if(res.completed)focusDealPrice(entry.key);})}/>:<></>}><input className="sale-product-input" onKeyDown={event=>productKeys(event,entry as SalesProposalEntry,direction)} readOnly={inlineScanKey===entry.key} aria-label="商品款号 / 名称 / 条码" placeholder="商品款号 / 名称 / 条码" autoComplete="off" spellCheck={false} role="combobox" aria-expanded={target?.key===entry.key&&!!state.picker} disabled={p.busy||!!state.lineEdit||!p.scope.active} value={(entry as SalesProposalEntry).query} onFocus={()=>open({key:entry.key,direction,spec:null,line:false})} onClick={()=>{if(target?.key!==entry.key||target.spec||!state.picker)open({key:entry.key,direction,spec:null,line:false});}} onChange={e=>{const raw=e.target.value;session.updateEntry(direction,{query:raw},entry.key);open({key:entry.key,direction,spec:null,line:false});}}/></ProposalTrigger>)}{!line&&product&&!compactIdentity&&<span className="sale-entry-name" title={product.name}>{product.name}</span>}{!compactIdentity&&giftBadge}</div></td>
   {(['color','fit','size'] as const).map(spec=><td key={spec}>{product?(compactIdentity?editIdentity(specLabels[spec],selection[spec]?.name,selection[spec]?.name,event=>editSpec(spec,event)):choosing(spec)):<span className="sale-muted">—</span>}</td>)}
   <td><div className={exchange&&product?"sale-quantity-control":undefined}>{exchange&&product&&<span data-line-direction>{session.preservesHistoricalSale?(entry.quantity.startsWith('-')?'退回':'销售'):'退货'}</span>}<input className={entry.quantity.startsWith('-')?'negative':''} inputMode="numeric" aria-label="本行数量" disabled={p.busy||!product} value={product?entry.quantity:''} onChange={e=>update({quantity:e.target.value})}/></div></td><td className="sale-num sale-muted">{product?.retailPrice??''}</td>
   <td>{product&&<input inputMode="decimal" aria-label="本行折扣" value={visiblePrice.discount} disabled={p.busy||entry.isGift===true} placeholder="折扣" onChange={e=>update({pricingRule:'DISCOUNT',discount:e.target.value,zeroConfirmed:false})}/>}</td>
   <td><input inputMode="decimal" aria-label="本行成交单价" placeholder="待填写" disabled={p.busy||!product||entry.isGift===true} value={visiblePrice.dealPrice} onChange={e=>update({dealPrice:e.target.value,pricingRule:'UNIT_PRICE',zeroConfirmed:false})}/></td><td className="sale-num">{product?display(lineAmount({...entry,product})):''}</td>
   <td className="ui-action-cell">{editing?<div className="tc-row-actions sale-row-actions mx-actions"><button type="button" className="btn sale-link" onClick={()=>{if(session.confirmLineEdit())close();}}>确认</button><button type="button" className="btn sale-link" onClick={()=>{session.cancelLineEdit();setLineQuery(null);close();}}>取消</button></div>:product&&<span className="tc-row-actions sale-row-actions sale-fixed-line-actions"><button type="button" className="btn sale-link" data-document-product disabled={p.busy||!p.viewProduct} title={p.viewProduct?undefined:'商品资料入口尚未接入'} onClick={()=>p.viewProduct?.({id:product.id,label:product.code+' '+product.name})}>查看</button><button type="button" className="btn sale-link" aria-pressed={entry.isGift===true} disabled={p.busy} onClick={()=>update({isGift:!entry.isGift,zeroConfirmed:false})}>{entry.isGift?'取消赠品':'赠品'}</button><button type="button" className="btn sale-link" disabled={p.busy} onClick={()=>{if(line){const idx=d.lines.findIndex(item=>item.key===entry.key);const removed=d.lines[idx];if(session.removeLine(entry.key)&&removed){const sel=salesProposalLineSelection(removed);setUndoLine({line:removed,index:idx,expectedDraft:session.getSnapshot().draft,label:[removed.product.code,sel.color?.name,sel.size?.name].filter(Boolean).join(' / ')});}}else session.clearEntry(direction,entry.key);}}>删除</button><span className="sale-line-extra-actions">{entry.isGift===null&&<button type="button" className="btn sale-link" disabled={p.busy} onClick={()=>update({isGift:false})}>确认普通商品</button>}{salesProposalNeedsZeroConfirmation({...entry,product})&&<button type="button" className="btn sale-link" disabled={p.busy} onClick={()=>zero(()=>update({zeroConfirmed:true}))}>确认零价</button>}</span></span>}</td></tr>;
 };
 const rows=d.settlements.length?d.settlements:[null];
 const focusPayment=(index:number,kind:'paymentMethod'|'paymentAccount')=>{const row=document.querySelector<HTMLElement>(`[data-funds-row="${index}"]`),origin=document.activeElement;if(!row||origin!==document.body&&!row.contains(origin))return;requestAnimationFrame(()=>{if(!p.scope.active||!row.isConnected||document.activeElement!==origin&&document.activeElement!==document.body)return;const label=`第${index+1}笔${kind==='paymentMethod'?'资金账户':exchange?'退款金额':'收款金额'}`;const roots:ParentNode[]=[row,...Array.from(row.querySelectorAll('*')).flatMap(node=>node.shadowRoot?[node.shadowRoot]:[])];for(const root of roots){const control=root.querySelector<HTMLElement>(`[aria-label="${label}"]`),target=control instanceof HTMLInputElement?control:control?.querySelector<HTMLInputElement>('input');if(target&&!target.disabled){target.focus({preventScroll:true});break;}}});};
 const paymentSummary=pricing?.length||d.settlements.length?salesPaymentSummary(money):'';
 return <section ref={form} className="tc-workbench tc-editor sale-workbench sale-editor"><div className="tc-head sale-head">{p.backAction}<h1>{p.number?'销货单':'新增销货单'}</h1><span className="tc-status" data-document-status="pending">未审核</span><span id="sale-save-state" className="sale-muted">{state.lineEdit?'· 正在改选，待确认':state.dirty?'· 有未保存修改':p.number?'· 已保存':'· 未保存'}</span><div className="actions">{p.actions}</div></div>
  <div className="tc-doc-header sale-doc-header"><div className="tc-gold-doc-fields sale-doc-fields"><label className="tc-gold-field sale-date-field"><span className="sale-field-label">单据日期 <span className="ui-required">*</span></span><span className="tc-arco-date-host"><SourceDate required label="单据日期" value={d.businessDate} disabled={p.busy} change={businessDate=>session.setHeader({businessDate})}/></span></label>
  <label className="tc-gold-field"><span className="sale-field-label">业务类型 <span className="ui-required">*</span></span><SourceSingle placeholder="请选择" label="业务类型" value={p.businessChoice===undefined?mode:p.businessChoice??'SALE'} clearable={false} items={[{value:'SALE',label:'销售'},{value:'RETURN_EXCHANGE',label:'退货'}]} disabled={p.busy||session.preservesHistoricalSale} change={raw=>{if(!raw)return;const value=raw==='SALE'?'SALE':'RETURN_EXCHANGE';const apply=()=>{if(session.setBusinessMode(value))p.chooseBusiness?.(value);close();};if(d.lines.length||Object.values(state.entries).some(rows=>rows.some(row=>row.product)))setConfirm({title:'切换业务类型吗？',text:'切换后，商品数量的正负会跟着变。请重新核对。',apply});else apply();}}/></label>
  {(['hall','salesperson','customer','warehouse'] as const).map(kind=><label className="tc-gold-field" key={kind}><span className="sale-field-label">{{hall:'营业厅',salesperson:'营业员',customer:'客户',warehouse:'出库仓'}[kind]} <span className="ui-required">*</span></span>{pick(kind,kind)}</label>)}
  <label className="tc-gold-field tc-gold-meta sale-number-field"><span className="sale-field-label">单号</span><strong className="sale-number-value">{p.number??'保存后生成'}</strong></label><label className="tc-gold-field sale-discount-field"><span className="sale-field-label">整单优惠 / 抹零</span>{!exchange?<input aria-label="整单优惠 / 抹零" inputMode="decimal" disabled={p.busy||mixedDiscountBlocked} value={focusedDiscount?d.orderDiscount:salesProposalMoneyInputDisplay(d.orderDiscount)} onFocus={focusDiscount} onBlur={()=>setFocusedDiscount(false)} onChange={e=>session.setHeader({orderDiscount:e.target.value})}/>:<span className="sale-read-value">{session.preservesHistoricalSale?salesProposalMoneyInputDisplay(d.orderDiscount):''}</span>}{mixedDiscountBlocked&&<small role="status">{mixedSalesDiscountNotice}</small>}</label><label className="tc-gold-field sale-due-field"><span className="sale-field-label">应结金额</span><strong className="sale-due-value">{display(money?.netDueMinor,'¥')}</strong></label>
  <div className="tc-gold-field sale-payment-field"><span className="sale-field-label">{exchange?'退款':'收款'}</span><div className="sale-payment-rows">{rows.map((payment,index)=><div className="sale-payment-row" key={index} data-funds-row={index}>{(['paymentMethod','paymentAccount'] as const).map(kind=><ProposalReference key={kind} session={session} picker={state.picker} active={reference===index+kind} label={`第${index+1}笔${kind==='paymentMethod'?'支付方式':'资金账户'}`} placeholder={kind==='paymentMethod'?'支付方式':'资金账户'} selected={kind==='paymentMethod'?payment?.method??null:payment?.account??null} disabled={p.busy||kind==='paymentAccount'&&(!d.hall||!payment?.method)} account={kind==='paymentAccount'} afterSelect={()=>focusPayment(index,kind)} {...(payment?{clear:()=>session.clearReference(kind,payment.key)}:{})} open={()=>{setPaymentNotice('');setReference(index+kind);setTarget(null);void session.openPaymentPicker(payment?.key??null,kind);}} close={close}/>)}<input aria-label={`第${index+1}笔${exchange?'退款金额':'收款金额'}`} inputMode="decimal" disabled={p.busy} value={payment?(payment.direction==='REFUND'?'-':'')+payment.amount:'0.00'} onChange={e=>{setPaymentNotice('');session.updateSignedSettlement(payment?.key??null,e.target.value);}}/><span className="sale-payment-actions">{index===rows.length-1&&rows.length<3&&<button type="button" className="btn sale-link" disabled={p.busy||!payment} onClick={()=>setPaymentNotice(session.addSettlement()?'':session.getSnapshot().notice??'请先填写有效金额，再添加下一笔。')}>添加</button>}{payment&&rows.length>1&&<button type="button" className="btn sale-link" disabled={p.busy} onClick={()=>{setPaymentNotice('');session.removeSettlement(payment.key);}}>删除</button>}</span></div>)}</div>{paymentSummary&&<small className={'sale-payment-balance '+(money?.balanced?'is-settled':'is-under')}>{paymentSummary}</small>}{paymentNotice&&<small role="alert">{paymentNotice}</small>}</div>
  </div></div><label className="sale-note-row"><span className="sale-field-label">备注</span><input aria-label="备注" placeholder="输入本单备注（可选）" disabled={p.busy} value={d.note} onChange={e=>session.setHeader({note:e.target.value})}/></label><div id="sale-error" role="alert">{[p.notice,state.errors.join('；'),state.notice].filter(Boolean).join('；')}</div>
  <section className="sale-entry-section" data-business-section="unified"><div className="tc-section-head sale-section-head"><strong>商品明细</strong>{inlineScanNote&&<span role="status">{inlineScanNote}</span>}{undoLine&&!p.busy&&<span role="status" className="sale-undo-bar">已删除「{undoLine.label}」 <button type="button" className="btn sale-link" disabled={p.busy} onClick={()=>{if(p.busy)return;session.restoreLine(undoLine.line,undoLine.index,undoLine.expectedDraft);setUndoLine(null);}}>撤回</button></span>}</div><div className="sale-lines" id="sale-lines"><table data-sale-proposal-lines className={"sale-lines-table"+(exchange?" sale-return-exchange-table":"")}><colgroup>{widths.map((width,index)=><col key={index} style={{width:exchange&&index===4?120:width}}/>)}</colgroup><thead><tr>{labels.map(label=><th key={label} className={label==='操作'?'ui-action-cell':undefined}>{label}</th>)}</tr></thead><tbody>{d.lines.map(line=>row(line,line.quantity.startsWith('-')?'IN':'OUT',true))}{(['IN','OUT'] as const).flatMap(direction=>state.entries[direction].filter(entry=>entry.product||entry.query.trim()||direction===section).map(entry=>({entry,direction}))).sort((a,b)=>(a.entry.order??Number.MAX_SAFE_INTEGER)-(b.entry.order??Number.MAX_SAFE_INTEGER)).map(({entry,direction})=>row(entry,direction,false))}</tbody></table></div></section>
  <footer id="sale-summary" className="tc-foot tc-gold-footer sale-summary">{!exchange&&<div className="sale-summary-detail"><strong>{pricing?new Set(pricing.map(row=>row.product.id)).size:'—'}款 {units?.quantity??'—'}件</strong>{units&&units.giftQuantity!=='0'&&<span>其中赠品{units.giftQuantity}件</span>}<FullCategoryTags summary={unchangedSalesCategorySummary(p.savedCategoryDetail,state)??salesDraftCategories(pricing)}/></div>}{exchange?<div className="sale-summary-primary"><strong>退回 {units?.incoming??'—'}件</strong>{session.preservesHistoricalSale&&<strong>销售 {units?.outgoing??'—'}件</strong>}<strong>{money?.netDueMinor==null?'差额':salesExchangeSummary(money.netDueMinor)}</strong></div>:<div className="sale-summary-primary"><strong>销售金额 {display(money?.grossMinor,'¥')}</strong><strong>优惠 {display(money?.orderDiscountMinor,'¥')}</strong><strong>应结 {display(money?.netDueMinor,'¥')}</strong></div>}</footer>
  {confirm&&<ConfirmDialog title={confirm.title} onCancel={()=>setConfirm(null)} onConfirm={()=>{confirm.apply();setConfirm(null);}}><p>{confirm.text}</p></ConfirmDialog>}
 </section>;
}
const updatedClock=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function updatedMinute(value:string|null){if(!value)return '';const date=new Date(value);if(Number.isNaN(date.getTime()))return value.replace('T',' ').slice(0,16);const parts=Object.fromEntries(updatedClock.formatToParts(date).map(({type,value})=>[type,value]));return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;}
export function SalesList(p:{session:ReplicaSalesSession;view:SalesListViewState;references:SalesReferenceReader;canCreate:boolean;open:(row:NormalSalesRow)=>void;create:()=>void;onAccessFailure:(error:HttpQueryError)=>void}) {
 const list=useDocumentListState({query:p.session.list.list,view:p.view,needsListRefresh:p.session.needsListRefresh,emptyFilter:emptySalesFilter,toParams:(f,s)=>salesParameters(f,s as SalesQueryPageSize),getDateError:f=>documentDateOrderMessage(f.startDate,f.endDate),denied:p.onAccessFailure});
 const {state,success,data,busy,draft,more,setMore,error,scrollRef:table,set,page,changed,execute,run,retry}=list,size=list.size as SalesQueryPageSize;
 const facts=pageFacts(page,size,data?.exactTotal??null);
 const goto=(n:number)=>{if(success&&n>=1&&BigInt(n)<=facts.pages){p.view.scrollTop=0;execute({...success.parameters,page:n},p.view.applied);}};
 const totals=useDocumentListTotals({scope:p.session.scope,busy,filter:success?.parameters.filter??null,exactTotal:data?.exactTotal??null,readRevision:data&&'readRevision'in data?data.readRevision:null,listSequence:success?.sequence??null,zeroTotals:{quantity:'0',incomingQuantity:'0',outgoingQuantity:'0',grossAmount:'0',orderDiscount:'0',netDue:'0'},readTotals:p.session.list.readTotals,onAccessFailure:p.onAccessFailure,onConflictRetry:()=>{if(!busy&&success)execute({...success.parameters},p.view.applied);}});
 const moreCount=Number(!!draft.number)+Number(!!draft.customer.length)+Number(!!draft.warehouse.length);
 const ref=(key:'hall'|'salesperson'|'customer'|'warehouse',label:string)=><SalesReferenceFilter resetKey={state.request?.sequence??0} scope={p.session.scope} reader={p.references} kind={key} label={label} selected={draft[key]} change={value=>set(key,value)} onAccessFailure={p.onAccessFailure}/>;
 return <section className="tc-workbench tc-list" data-document-list="sales"><div className="tc-head"><h1>销货单列表</h1>{p.canCreate&&<button type="button" className="btn primary" onClick={p.create}>新增销货单</button>}</div>
 <form id="sale-filter" className="tc-filters tc-filters-two-row" onSubmit={e=>e.preventDefault()}><div className="tc-filter-row tc-filter-primary">
 <label className="tc-date-field"><span>开始日期</span><span className="tc-arco-date-host"><SourceDate label="开始日期" value={draft.startDate} change={value=>set('startDate',value)}/></span></label>
 <label className="tc-date-field"><span>结束日期</span><span className="tc-arco-date-host"><SourceDate label="结束日期" value={draft.endDate} change={value=>set('endDate',value)}/></span></label>
 <label className="tc-status-field"><span>状态</span><span className="tc-filter-multi-host"><SourceMulti resetKey={state.request?.sequence??0} label="状态" selected={draft.statuses.map(id=>({id,label:salesStatusLabels[id]}))} items={(['DRAFT','APPROVED','VOID'] as const).map(id=>({id,label:salesStatusLabels[id]}))} change={items=>set('statuses',items.map(x=>x.id as 'DRAFT'|'APPROVED'|'VOID'))}/></span></label>
 <label><span>业务类型</span><span className="tc-filter-multi-host"><SourceMulti resetKey={state.request?.sequence??0} label="业务类型" selected={draft.businessTypes.map(id=>({id,label:id==='SALE'?'销售':'退货/换货'}))} items={[{id:'SALE',label:'销售'},{id:'RETURN_EXCHANGE',label:'退货/换货'}]} change={items=>set('businessTypes',items.map(x=>x.id as 'SALE'|'RETURN_EXCHANGE'))}/></span></label>
 <label><span>营业厅</span>{ref('hall','营业厅')}</label><label><span>营业员</span>{ref('salesperson','营业员')}</label>
 <div className="tc-filter-actions"><button type="button" className="btn tc-filter-toggle" aria-expanded={more} aria-controls="sale-extra-filters" onClick={()=>setMore(value=>!value)}><span className="iw-filter-icon" aria-hidden>☷</span><span>{more?'收起筛选':'高级筛选'}</span>{moreCount>0&&<span className="iw-filter-count">{moreCount}</span>}<ExpandCaret direction={more ? 'up' : 'down'} /></button><button type="button" className="btn primary" disabled={busy} onClick={()=>run()}>查询</button><button type="button" className="btn" onClick={()=>run(true)}>重置</button></div></div>
 {more&&<div className="tc-filter-row tc-filter-secondary" id="sale-extra-filters"><label className="tc-number-field"><span>单号</span><input name="q" aria-label="销货单号" autoComplete="off" value={draft.number} placeholder="输入单号模糊搜索" onChange={e=>set('number',e.target.value)}/></label><label><span>客户</span>{ref('customer','客户')}</label><label><span>出库仓</span>{ref('warehouse','仓库')}</label></div>}</form>
 <p className="ui-query-note" role="status" data-pending={changed}>{busy?'正在读取销货单…':changed?'条件已修改，点击“查询”更新结果。':'修改条件后点击“查询”；“重置”恢复全部结果。'}</p>
 <div id="sale-list-scroll" className="tc-list-scroll" aria-busy={busy} ref={table} onScroll={e=>{p.view.scrollTop=e.currentTarget.scrollTop;p.view.scrollLeft=e.currentTarget.scrollLeft;}}>{(state.phase==='error'||error)&&<div className="tc-empty" role="alert">{error||'销货单读取失败'} {!error&&<button className="btn" onClick={retry}>重试</button>}</div>}{data?<><table><thead><tr>{['日期','销货单号','状态','业务类型','营业厅','营业员','商品信息','数量','金额','最后更新','操作'].map(x=><th key={x} className={x==='操作'?'ui-action-cell':x==='数量'||x==='金额'?'tc-num':undefined}>{x}</th>)}</tr></thead><tbody>{data?.items.map(row=><tr key={documentRowKey(row)}><td>{row.businessDate??'—'}</td><td><button className="btn tc-link" onClick={()=>p.open(row)}>{row.number}</button></td><td><span data-document-status={row.status==='APPROVED'?'effective':row.status==='VOID'?'void':'pending'} className="tc-state-tag">{salesStatusLabels[row.status]}</span></td><td>{row.businessType==='SALE'?'销售':isCurrentPureReturnListRow(row)?'退货':'退货/换货'}</td><td title={salesHallLabel(row.hallName,row.hallId,row.historicalHallEvidence,row.dataset==='HISTORY',row.historicalHallDiffersFromCurrent)}>{salesHallLabel(row.hallName,row.hallId,row.historicalHallEvidence,row.dataset==='HISTORY',row.historicalHallDiffersFromCurrent)}</td><td title={row.salespersonName??''}>{row.salespersonName??''}</td><td>{'currentCategoryNames' in row&&row.currentCategoryNames!==undefined?<span className="tc-product-tags">{row.currentCategoryNames.length?row.currentCategoryNames.map(name=><span className="tc-product-tag" key={name}>{name}</span>):'—'}</span>:<CategoryTags summary={row.categorySummary}/>}</td><td className="tc-num">{row.businessType==='SALE'?(row.quantity??'—'):isCurrentPureReturnListRow(row)?`退${row.incomingQuantity??'—'}`:`退${row.incomingQuantity??'—'} · 换${row.outgoingQuantity??'—'}`}</td><td className="tc-num">{row.netDue===null?'—':salesMoney(row.netDue)}</td><td>{row.updatedAt?updatedMinute(row.updatedAt):row.dataset==='HISTORY'?(row.updatedLocalAt??'—'):'—'}</td><td className="ui-action-cell"><button className="btn tc-link" onClick={()=>p.open(row)}>查看</button></td></tr>)}</tbody></table>{!data?.items.length&&<div className="tc-empty">没有符合条件的销货单</div>}</>:!busy&&!state.error&&!error&&<div className="tc-empty">列表资料尚未读取</div>}</div>
 <footer className="tc-foot tc-list-pagination">{data?<Pagination documentNavigation unit="张" pageSizes={[20,50,100,200]} selectLabel="每页销货单数量" className="tc-document-pagination" page={page} size={size} total={BigInt(data.exactTotal)} busy={busy} summary={renderSalesTotalsSummary(totals.state,totals.retry,busy)} change={goto} sizeChange={value=>{const next=value as SalesQueryPageSize;if(success)execute({...success.parameters,page:1,pageSize:next},p.view.applied);}}/>:<span>分页资料尚未读取</span>}</footer></section>;
}
export function ListPage(p:Options){return <SalesList session={p.session} view={p.view} references={p.references} canCreate={p.manualCreate} open={row=>{p.session.selection.row=row;p.navigate((row.status==='DRAFT'&&p.existingEdit&&p.principal.role!=='SALESPERSON'?'sales/edit/':'sales/view/')+encodeURIComponent(row.documentId));}} create={()=>p.navigate('sales/new')} onAccessFailure={p.denied}/>;}
export function ReadDocument(p:Options&{id:string}){
 const [query]=useState(()=>new LatestQuery({scope:p.scope,execute:p.session.readViewDetail??p.session.reader.readDetail}));
 const state=useSyncExternalStore(query.subscribe,query.getSnapshot,query.getSnapshot);
 const editor=useSyncExternalStore(p.session.editor.subscribe,p.session.editor.getSnapshot,p.session.editor.getSnapshot);
 const [action,setAction]=useState<'APPROVE'|'UNAPPROVE'|'VOID'|null>(null),[notice,setNotice]=useState(''),[historyOpen,setHistoryOpen]=useState(false);
 const productRead=useRef<AbortController|null>(null);useEffect(()=>()=>productRead.current?.abort(),[p.scope]);
 const viewSku=async(skuId:string,label:string)=>{if(!p.viewProduct)return;productRead.current?.abort();const own=new AbortController();productRead.current=own;const signal=AbortSignal.any([own.signal,p.scope.signal]),detail=query.getSnapshot().success?.data;if(!detail)return;try{const h=detail.document.header;if(h.hallId===null){setNotice('营业厅归属待核，暂不可按当前厅读取商品资料。');return;}const rows=await p.session.current.readSkuBatch({context:{kind:'SALES',hallId:h.hallId},skuIds:[entityId('sku',skuId)]},signal);if(signal.aborted||!p.scope.active)return;const actual=rows.find(row=>row.id===skuId);if(!actual){setNotice('原规格的当前商品身份尚未取得。');return;}p.viewProduct({id:actual.productId,label});}catch(error){if(signal.aborted||!p.scope.active)return;if(error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(error.kind))p.denied(error);else setNotice('商品资料未能读取，请重试。');}};

 const refresh=async()=>{
  const active=()=>{
   const route=p.scope, session=p.session.scope;
   return route.active&&session.active&&query.getSnapshot().phase!=='disposed'
    &&route.identity.accountId===session.identity.accountId&&route.identity.sessionRevision===session.identity.sessionRevision
    &&route.identity.permissionRevision===session.identity.permissionRevision;
  };
  if(!active())return;
  const owner=p.session.editor;
  const salesId=entityId('sales',p.id);
  const read=await owner.commands.readCurrent();
  if(!active())return;
  const candidate=owner.getSnapshot().command.editor?.current;
  const shown=query.getSnapshot().success?.data;
  if(read&&candidate?.document.header.id===salesId&&(!shown||candidate.document.header.version>=shown.document.header.version)
    &&owner.adoptCurrent(true)&&active()){
   const adopted=owner.getSnapshot().command.editor?.detail;
   if(adopted===candidate){
    query.acceptAuthoritative({salesId},adopted);
    p.view.reload=true;
    setNotice('已重新读取服务器单据。');
    return;
   }
  }
  if(active())setNotice('原操作已确认，当前单据尚未重新读取，请继续读取核实。');
 };
 const submit=async()=>{const intent=action,shown=state.success?.data;setAction(null);if(!intent||!shown)return;const result=await submitDisplayedSalesAction(p.session,shown,intent);if(result==='committed')await refresh();else if(result==='changed'){p.view.reload=true;await query.run({salesId:entityId('sales',p.id)});setNotice('单据已更新，请核对最新内容后再操作。');}else setNotice(p.session.editor.getSnapshot().command.notice??'状态操作尚未完成，请核对当前提示或原回执。');};
 useEffect(()=>{void query.run({salesId:entityId('sales',p.id)});return()=>query.dispose();},[query,p.id]);
 useEffect(()=>{if(state.error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(state.error.kind))p.denied(state.error);},[state.error]);
 const detail=state.success?.data,h=detail?.document.header,role=p.principal.role,localHall=!!h&&p.principal.hallId!==null&&p.principal.hallId===h.hallId;
 const ownsDraft=!!h&&(role!=='SALESPERSON'||(localHall&&h.createdByAccountId===p.principal.accountId));
 const retiredExchange=!!detail&&isLegacyExchangeSale(detail.document);
 const legacyFallback=!!detail&&!!h&&(h.hallId===null||(detail.stockBasis==='CUTOFF_HISTORY'&&h.businessType==='SALE'&&detail.document.lines.some(row=>row.quantity.startsWith('-')))||detail.document.lines.some(row=>row.pricingRule===null||row.zeroConfirmed===null||row.isGift===null||row.allocatedDiscount===null)||detail.document.settlements.some(row=>row.paymentMethodId===null));
 const canAutoEdit=!!detail&&!!h&&!retiredExchange&&!legacyFallback&&p.existingEdit&&(p.session.ordinary||detail.stockBasis==='RUNTIME_LEDGER')&&h.status==='DRAFT'&&ownsDraft;
 const autoEditRedirected=useRef<string|null>(null);
 useEffect(()=>{
  if(!canAutoEdit||autoEditRedirected.current===p.id||!p.scope.active)return;
  autoEditRedirected.current=p.id;
  p.session.editor.discardEditor(true);
  p.navigate('sales/edit/'+encodeURIComponent(p.id));
 },[canAutoEdit,p.id,p.scope,p.navigate,p.session.editor]);
 if(state.phase!=='success'||!state.success||!detail||!h)return <div className="sale-empty" role={state.error?'alert':'status'}>{state.error?'销货单读取失败。':'正在读取销货单…'}{!!state.error&&<button className="btn" onClick={()=>void query.run({salesId:entityId('sales',p.id)})}>重试</button>}</div>;
 if(canAutoEdit)return <div className="sale-empty" role="status">正在打开销货单…</div>;
 const readHistory=p.session.reader.readHistory;
 const needsHistory=p.session.ordinary&&detail.stockBasis==='CUTOFF_HISTORY';
 const readOutput=async(signal:AbortSignal)=>{
  const checked=await p.session.reader.readDetail({parameters:{salesId:h.id},signal:AbortSignal.any([signal,p.scope.signal]),identity:p.scope.identity,routeInstanceId:p.scope.routeInstanceId,entityId:p.scope.entityId})
   .catch(error=>{if(!signal.aborted&&p.scope.active&&error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(error.kind))p.denied(error);throw error;});
  if(!p.scope.active||checked.document.header.version!==h.version||checked.document.header.id!==h.id)throw new Error('Displayed document changed');
  return salesDocumentOutput(checked);
 };
 const mayWrite=!retiredExchange&&p.existingEdit&&(p.session.ordinary||detail.stockBasis==='RUNTIME_LEDGER'),busy=editor.preparing||editor.command.editor?.phase==='loading'||['submitting','checking','replaying','uncertain','committed'].includes(editor.command.write.phase);
 return <><SalesReadBody detail={detail} deferHistoricalHall={needsHistory} backAction={<DocumentDetailBack onBack={()=>p.navigate('sales')} disabled={busy}/>} {...(p.viewProduct?{viewSku:(skuId:string,label:string)=>void viewSku(skuId,label)}:{})} actions={<>{mayWrite&&h.status==='DRAFT'&&ownsDraft&&<><button className="btn sale-delete-action" disabled={busy} onClick={()=>setAction('VOID')}>作废</button><button className="btn" disabled={busy} onClick={()=>{p.session.editor.discardEditor(true);p.navigate('sales/edit/'+encodeURIComponent(p.id));}}>修改</button><button className="btn primary" disabled={busy} onClick={()=>setAction('APPROVE')}>审核</button></>}{mayWrite&&h.status==='APPROVED'&&role!=='SALESPERSON'&&<button className="btn" disabled={busy} onClick={()=>setAction('UNAPPROVE')}>弃审</button>}<AsyncLeaf load={loadDocumentOutputActions} scope={p.scope} label="输出功能" pending={<><button className="btn" disabled>导出</button><button className="btn" disabled>打印</button></>}>{DocumentOutputActions=><DocumentOutputActions sourceKey={`${h.id}:${h.version}`} {...(!busy&&!editor.preparing&&p.scope.active&&p.session.editor.canLeave()?(needsHistory?{loadDocument:readOutput}:{getDocument:()=>salesDocumentOutput(detail)}):{})} unavailableReason="请先完成当前操作并读取已保存单据"/>}</AsyncLeaf>{p.session.reader.readHistory&&<button className="btn" disabled={busy} onClick={()=>setHistoryOpen(true)}>操作历史</button>}</>}/><p role="status">{notice||editor.notice||editor.command.notice||(retiredExchange?'旧版换货记录只能查看。补发商品请另开销售单。':'')}</p>{historyOpen&&readHistory&&<SalesHistory scope={p.scope} id={p.id} reader={{readHistory}} close={()=>setHistoryOpen(false)} denied={p.denied}/>}{editor.command.write.phase==='committed'&&<button className="btn" onClick={()=>void refresh()}>重新读取单据</button>}<WriteRecovery session={p.session} committed={()=>void refresh()}/>{action&&<ConfirmDialog tone={action==='VOID'?'danger':'normal'} title={{APPROVE:'审核这张单吗？',UNAPPROVE:'确认弃审这张单吗？',VOID:'作废这张单吗？'}[action]} confirmLabel={{APPROVE:'确认审核',UNAPPROVE:'确认弃审',VOID:'确认作废'}[action]} onCancel={()=>setAction(null)} onConfirm={()=>void submit()}><p>{{APPROVE:'审核后，会按这张单更新库存和结算记录。',UNAPPROVE:'弃审后库存会撤回本次变动，单据将恢复为未审核并可直接修改。',VOID:`作废后，单据 ${h.number} 不能再修改或审核，但仍可查看。`}[action]}</p></ConfirmDialog>}</>;

}
const pickUnique = <T extends { readonly isRecommended?: boolean }>(res: { readonly recommendationAvailability?: string; readonly items: readonly T[] } | null) => {
  if (!res) return undefined;
  const rec = res.recommendationAvailability === 'AVAILABLE' ? res.items.filter(r => r.isRecommended === true) : [];
  return rec.length === 1 ? rec[0] : res.items.length === 1 ? res.items[0] : undefined;
};
export function NewDocument(p: Options) {
  const session = p.session, created = useSyncExternalStore(session.create.subscribe, session.create.getSnapshot, session.create.getSnapshot), editor = useSyncExternalStore(session.editor.subscribe, session.editor.getSnapshot, session.editor.getSnapshot);
  const [discard, setDiscard] = useState(false), [notice, setNotice] = useState<string | null>(null), [approving, setApproving] = useState(false), approvePending = useRef(false);
  const [businessChoice, setBusinessChoice] = useState(session.presentation.businessChoice ?? 'SALE');
  const chooseBusiness = (v: 'SALE' | 'RETURN_EXCHANGE' | null) => { session.presentation.businessChoice = v; setBusinessChoice(v ?? 'SALE'); };
  const def = session.presentation.salespersonDefault, defReq = useRef<AbortController | null>(null), [spNotice, setSpNotice] = useState(def.notice);
  const setDefNotice = (v: string | null) => { def.notice = v; setSpNotice(v); };
  const salespersonIntent = () => { def.touched = true; def.attempted = true; defReq.current?.abort(); setDefNotice(null); setNotice(null); };
  useEffect(() => {
    const writable = () => !session.editor.commands.hasUnresolvedWrite && session.editor.getSnapshot().command.write.phase !== 'committed' && !session.editor.getSnapshot().preparing && !session.create.getSnapshot().preparing && session.editor.getSnapshot().command.editor?.mode !== 'EXISTING';
    if (def.attempted || def.touched || session.proposal.getSnapshot().draft.salesperson || !session.currentEmployee.id || !session.proposal.matchesIdentity(p.scope) || !writable()) return;
    let active = true; const ctrl = new AbortController(); defReq.current = ctrl;
    const signal = AbortSignal.any([ctrl.signal, p.scope.signal, session.scope.signal]);
    const current = () => active && !signal.aborted && !def.touched && session.proposal.matchesIdentity(p.scope) && writable();
    void (async () => {
      try {
        const beforeSp = session.proposal.getSnapshot().draft, exact = await session.current.readAuthenticatedSalesperson(signal);
        if (!current()) return;
        def.attempted = true;
        if (exact?.id === session.currentEmployee.id && session.proposal.applyDefaultSalesperson(exact, session.currentEmployee.id, beforeSp)) setDefNotice(null);
        else if (!session.proposal.getSnapshot().draft.salesperson) setDefNotice('当前登录员工未在可选在职人员中找到，请手工选择营业员。');
        if (!current()) return;
        const prefHall = p.principal.hallId ?? exact?.hallId ?? null;
        let hall = session.proposal.getSnapshot().draft.hall;
        if (!hall) {
          const before = session.proposal.getSnapshot().draft, halls = await session.current.readSalesReferences({ kind: 'hall', hallId: null, search: '', page: 1, pageSize: 20 }, signal);
          if (!current()) return;
          const m = prefHall ? halls.items.find(r => r.id === prefHall) : halls.items.length === 1 ? halls.items[0] : undefined;
          if (m && session.proposal.applyDefaultReference('hall', m, before)) hall = session.proposal.getSnapshot().draft.hall;
        }
        if (!hall || !current()) return;
        const hallId = entityId('hall', hall.id), stillHall = () => current() && session.proposal.getSnapshot().draft.hall?.id === hall!.id;
        const beforeWh = session.proposal.getSnapshot().draft, wh = pickUnique(await session.current.readSalesReferences({ kind: 'warehouse', hallId, search: '', page: 1, pageSize: 20 }, signal).catch(() => null));
        if (!stillHall()) return;
        if (wh && wh.hallId === hall.id) session.proposal.applyDefaultReference('warehouse', wh, beforeWh);
        const beforeCust = session.proposal.getSnapshot().draft, cust = pickUnique(await session.current.readSalesReferences({ kind: 'customer', hallId, search: '', page: 1, pageSize: 20 }, signal).catch(() => null));
        if (!stillHall()) return;
        if (cust) session.proposal.applyDefaultReference('customer', cust, beforeCust);
        const beforeSettle = session.proposal.getSnapshot().draft, method = pickUnique(await session.current.readSalesReferences({ kind: 'paymentMethod', hallId, search: '', page: 1, pageSize: 20 }, signal).catch(() => null));
        if (!stillHall() || !method || session.proposal.getSnapshot().draft.settlements.length) return;
        const acct = pickUnique(await session.current.readSalesReferences({ kind: 'paymentAccount', hallId, paymentMethodId: entityId('paymentMethod', method.id), search: '', page: 1, pageSize: 20 }, signal).catch(() => null));
        if (stillHall() && acct) session.proposal.applyDefaultSettlement(method, acct, beforeSettle);
      } catch (e) { if (current()) { def.attempted = true; if (e instanceof HttpQueryError && ['unauthenticated', 'forbidden'].includes(e.kind)) p.denied(e); else setDefNotice('当前登录员工资料读取失败，请手工选择在职营业员。'); } }
    })();
    return () => { active = false; ctrl.abort(); if (defReq.current === ctrl) defReq.current = null; };
  }, [session, p.scope, p.principal.hallId]);
  const busy = approving || created.preparing || ['submitting', 'checking', 'replaying', 'uncertain', 'committed'].includes(editor.command.write.phase);
  const finish = (salesId: string, approved: boolean) => { Object.assign(p.view, { draft: emptySalesFilter(), applied: emptySalesFilter(), scrollTop: 0, scrollLeft: 0, reload: true }); delete p.view.requested; session.proposal.reset(true); session.editor.discardEditor(true); p.onCommitted(); p.navigate((approved || !p.existingEdit ? 'sales/view/' : 'sales/edit/') + encodeURIComponent(salesId)); };
  const approveSaved = async (savedId: string, savedVersion: number) => {
    setApproving(true);
    try {
      session.editor.discardEditor(true); const opened = await session.editor.openExisting(savedId); if (!p.scope.active) return;
      const h = session.editor.getSnapshot().command.editor?.detail?.document.header;
      if (opened && h && h.version === savedVersion && h.status === 'DRAFT') {
        const ok = await session.editor.submit('APPROVE'); if (!p.scope.active) return;
        const after = session.editor.getSnapshot().command.write;
        if (ok && after.phase === 'committed') { finish(savedId, true); return; }
        if (['submitting', 'checking', 'replaying', 'uncertain'].includes(after.phase)) return;
      }
      finish(savedId, false);
    } finally { if (p.scope.active) setApproving(false); }
  };
  const done = () => {
    const w = session.editor.getSnapshot().command.write;
    if (w.phase === 'rejected') { approvePending.current = false; return; }
    if (w.phase !== 'committed' || !w.result) return;
    if (approvePending.current && w.result.status === 'DRAFT') { approvePending.current = false; void approveSaved(w.result.salesId, w.result.version); return; }
    approvePending.current = false; finish(w.result.salesId, w.result.status === 'APPROVED');
  };
  const save = async (andApprove = false) => {
    if (!businessChoice) { setNotice('请选择业务类型。'); return; }
    setNotice(null); approvePending.current = andApprove; if (andApprove) setApproving(true);
    try {
      await session.create.save();
      const w = session.editor.getSnapshot().command.write;
      if (['submitting', 'checking', 'replaying', 'uncertain'].includes(w.phase)) return;
      if (w.phase !== 'committed' || !w.result) { approvePending.current = false; return; }
      if (!approvePending.current) { finish(w.result.salesId, false); return; }
      approvePending.current = false; await approveSaved(w.result.salesId, w.result.version);
    } catch { approvePending.current = false; if (p.scope.active) setNotice('保存尚未完成，已填内容已保留。'); } finally { if (p.scope.active) setApproving(false); }
  };
  return <><SalesProposalForm onSalespersonIntent={salespersonIntent} businessChoice={businessChoice} chooseBusiness={chooseBusiness} currentEmployeeId={session.currentEmployee.id} {...(p.viewProduct ? { viewProduct: p.viewProduct } : {})} session={session.proposal} scope={p.scope} productReader={p.productReader} denied={p.denied} busy={busy} notice={notice ?? spNotice ?? created.notice ?? editor.notice ?? editor.command.notice} actions={<><button className="btn" disabled={busy} onClick={() => salesCanLeave(session) ? p.navigate('sales') : setDiscard(true)}>返回列表</button><button className="btn" disabled={busy} onClick={() => void save(false)}>{busy && !approving ? '保存中…' : '保存'}</button><button type="button" className="btn primary" disabled={busy} onClick={() => void save(true)}>{approving ? '保存并审核中…' : '保存并审核'}</button></>} /><WriteRecovery session={session} committed={done} />{discard && <ConfirmDialog tone="danger" title={unsavedChanges.leaveTitle} cancelLabel="继续编辑" confirmLabel="放弃并返回" onCancel={() => setDiscard(false)} onConfirm={() => { approvePending.current = false; if (session.editor.discardEditor(true) && session.proposal.reset(true)) { setDiscard(false); p.onDiscarded(); p.navigate('sales'); } }}><p>{unsavedChanges.leaveBody}</p></ConfirmDialog>}</>;
}
function useEditExit(p:Options&{id:string},busy:boolean,dirty:()=>boolean){
 const [destination,setDestination]=useState<'list'|'document'|null>(null);
 const finish=(next:'list'|'document')=>{
  if(busy||!p.scope.active||!p.session.editor.discardEditor(true))return;
  setDestination(null);p.onDiscarded();
  p.navigate(next==='list'?'sales':'sales/view/'+encodeURIComponent(p.id));
 };
 const leave=(next:'list'|'document')=>{
  if(busy||!p.scope.active)return;
  if(dirty())setDestination(next);else finish(next);
 };
 return {
  back:<DocumentDetailBack onBack={()=>leave('list')} disabled={busy}/>,
  cancel:()=>leave('document'),
  dialog:destination&&<ConfirmDialog tone="danger" title={unsavedChanges.discardTitle} onCancel={()=>setDestination(null)} onConfirm={()=>finish(destination)} cancelLabel="继续编辑" confirmLabel="放弃修改" confirmDisabled={busy}><p>{unsavedChanges.discardBody}</p></ConfirmDialog>,
 };
}

export function EditDocument(p:Options&{id:string}) {
 const editor=p.session.editor;
 const exit=useEditExit(p,editor.commands.hasUnresolvedWrite,()=>editor.hasDirtyDraft);
 const [legacyExchange,setLegacyExchange]=useState<NonNullable<ReturnType<typeof editor.getSnapshot>['command']['editor']>['detail']|null>(null);
 const [fallback,setFallback]=useState(false);
 const [model,setModel]=useState<SalesExistingDocumentSession|null>(null),[notice,setNotice]=useState('正在读取单据…'),[bannerNotice,setBannerNotice]=useState(''),[attempt,setAttempt]=useState(0),[loading,setLoading]=useState(true);
 useEffect(()=>{setBannerNotice('');},[p.id]);
 useEffect(()=>{let active=true;setModel(null);setFallback(false);setLegacyExchange(null);setLoading(true);setNotice('正在读取单据…');void(async()=>{try{if(!await editor.openExisting(p.id)){if(active&&p.scope.active)setNotice('单据未能读取，当前输入已保留。');return;}const loaded=editor.getSnapshot().command.editor?.detail;if(loaded&&isLegacyExchangeSale(loaded.document)){if(active&&p.scope.active)setLegacyExchange(loaded);return;}if(p.session.ordinary&&editor.editable&&!editor.canUseExistingProposal){const detail=editor.getSnapshot().command.editor?.detail;if(detail&&(detail.document.header.hallId===null||(detail.stockBasis==='CUTOFF_HISTORY'&&detail.document.header.businessType==='SALE'&&detail.document.lines.some(row=>row.quantity.startsWith('-')))||detail.document.lines.some(row=>row.pricingRule===null||row.zeroConfirmed===null||row.isGift===null||row.allocatedDiscount===null)||detail.document.settlements.some(row=>row.paymentMethodId===null))){if(active&&p.scope.active)setFallback(true);return;}}const next=editor.prepareExistingDocument();if(!next){if(active&&p.scope.active)setNotice('当前单据编辑资料未就绪，请返回单据核对后重试。');return;}if(active&&p.scope.active)setNotice('正在核对商品规格…');await next.initialize();if(active&&p.scope.active){setModel(next);setNotice(next.getSnapshot().notice??'');}}catch(error){if(active&&p.scope.active){if(error instanceof HttpQueryError&&['unauthenticated','forbidden'].includes(error.kind))p.denied(error);else setNotice('编辑资料读取失败，当前输入已保留。');}}finally{if(active&&p.scope.active)setLoading(false);}})();return()=>{active=false;};},[p.id,attempt]);
 if(legacyExchange)return <><SalesReadBody detail={legacyExchange} backAction={exit.back} actions={<button type="button" className="btn" onClick={exit.cancel}>返回单据</button>}/><p role="status">旧版换货记录只能查看，原商品、数量和金额不变。补发商品请另开销售单。</p>{exit.dialog}</>;
 if(fallback)return <PreservingFactsForm {...p}/>;
 return model?<ExistingForm {...p} model={model} bannerNotice={bannerNotice} clearBanner={()=>setBannerNotice('')} reload={(msg='')=>{setBannerNotice(msg);setAttempt(value=>value+1);}}/>:<section className="tc-workbench tc-editor sale-workbench sale-editor sale-edit-preparation">
  <div className="tc-head">{exit.back}<h1>编辑销货单</h1><div className="actions"><button type="button" className="btn" onClick={exit.cancel}>返回单据</button>
   {!loading&&<button type="button" className="btn primary" onClick={()=>setAttempt(value=>value+1)}>重试</button>}</div></div>
  <div className="sale-edit-preparation-panel" aria-busy={loading}>
   {loading?<><p className="sale-edit-preparation-status" role="status"><span className="sale-edit-preparation-spinner" aria-hidden/>{notice}</p>
    <div className="sale-edit-preparation-placeholder" aria-hidden><span/><span/><span/></div></>:<p className="sale-edit-preparation-status" role="alert">{bannerNotice?`${bannerNotice}（${notice}）`:notice}</p>}
  </div>
 {exit.dialog}</section>;
}
function ExistingForm(p:Options&{id:string;model:SalesExistingDocumentSession;bannerNotice:string;clearBanner:()=>void;reload:(msg?:string)=>void}){
 const model=useSyncExternalStore(p.model.subscribe,p.model.getSnapshot,p.model.getSnapshot),editor=useSyncExternalStore(p.session.editor.subscribe,p.session.editor.getSnapshot,p.session.editor.getSnapshot);
 const [businessChoice,setBusinessChoice]=useState<'SALE'|'RETURN_EXCHANGE'|null>(salesBusinessMode(p.model.original?.document.header.businessType??'SALE'));
 const [confirmAction,setConfirmAction]=useState<'APPROVE'|'VOID'|null>(null),[actionBusy,setActionBusy]=useState(false),[actionNotice,setActionNotice]=useState(''),[historyOpen,setHistoryOpen]=useState(false),approveAfterSavePending=useRef(false),disposedAction=useRef<'APPROVE'|'VOID'|null>(null);
 useEffect(()=>{
  if(editor.command.write.phase==='rejected')approveAfterSavePending.current=false;
  if(!model.disposed||actionBusy||editor.command.write.phase!=='rejected'||!p.scope.active)return;
  const reason=editor.command.notice??(disposedAction.current==='VOID'?'作废未完成，请核对后再试。':'审核未通过，请修正后再试。');
  p.reload(disposedAction.current==='VOID'?reason:`草稿已保存；${reason}`);
 },[model.disposed,actionBusy,editor.command.write.phase,editor.command.notice]);
 const approveAfterSave=async(savedVersion:number)=>{
  disposedAction.current='APPROVE';setActionBusy(true);
  try{
   p.view.reload=true;
   p.session.editor.discardEditor(true);
   if(!await p.session.editor.openExisting(p.id)||!p.scope.active){if(p.scope.active)p.reload('草稿已保存；重新打开单据失败，请核对后再审核。');return;}
   const reopened=p.session.editor.getSnapshot().command.editor?.detail?.document.header;
   if(!reopened||reopened.version!==savedVersion||reopened.status!=='DRAFT'){p.reload('单据已保存，但期间已被其他人修改，请核对最新内容后再审核。');return;}
   await p.session.editor.submit('APPROVE');
   if(!p.scope.active)return;
   const write=p.session.editor.getSnapshot().command.write;
   if(write.phase==='committed'&&write.result){
    p.view.reload=true;p.session.editor.discardEditor(true);p.onCommitted();
    p.navigate('sales/view/'+encodeURIComponent(write.result.salesId));
   }else if(!['submitting','checking','replaying','uncertain'].includes(write.phase)){
    p.reload('草稿已保存；'+(p.session.editor.getSnapshot().command.notice??'审核未通过，请修正后再试。'));
   }
  }finally{if(p.scope.active)setActionBusy(false);}
 };
 const done=()=>{
  const write=p.session.editor.getSnapshot().command.write;
  if(write.phase==='rejected'){approveAfterSavePending.current=false;return;}
  if(write.phase==='committed'&&write.result){
   if(approveAfterSavePending.current&&write.result.status==='DRAFT'){
    approveAfterSavePending.current=false;
    void approveAfterSave(write.result.version);
    return;
   }
   approveAfterSavePending.current=false;
   p.view.reload=true;
   const finalStatus=write.result.status;
   p.session.editor.discardEditor(true);
   if(finalStatus==='DRAFT'){p.reload('已保存');}
   else{p.onCommitted();p.navigate('sales/view/'+encodeURIComponent(write.result.salesId));}
  }
 };
 const busy=actionBusy||model.preparing||editor.preparing||['submitting','checking','replaying','uncertain','committed'].includes(editor.command.write.phase);
 const exit=useEditExit(p,busy,()=>p.model.hasDirtyDraft||p.session.editor.hasDirtyDraft);
 const runStatusAction=async()=>{
  const intent=confirmAction;setConfirmAction(null);
  if(!intent||!p.scope.active)return;
  const originalVersion=p.model.original?.document.header.version??null;
  let discarded=false;
  p.clearBanner();setActionNotice('');approveAfterSavePending.current=false;setActionBusy(true);
  try{
   if(intent==='APPROVE'&&(p.model.hasDirtyDraft||p.session.editor.hasDirtyDraft)){
    approveAfterSavePending.current=true;
    const saved=await p.model.save();
    if(!p.scope.active)return;
    const saveWrite=p.session.editor.getSnapshot().command.write;
    if(['submitting','checking','replaying','uncertain'].includes(saveWrite.phase))return;
    if(!saved||saveWrite.phase!=='committed'||!saveWrite.result){approveAfterSavePending.current=false;return;}
    if(approveAfterSavePending.current){approveAfterSavePending.current=false;await approveAfterSave(saveWrite.result.version);}
    return;
   }else if(intent==='VOID'&&(p.model.hasDirtyDraft||p.session.editor.hasDirtyDraft)){
    discarded=true;disposedAction.current='VOID';
    p.session.editor.discardEditor(true);
    if(!await p.session.editor.openExisting(p.id)||!p.scope.active){if(p.scope.active)p.reload('重新读取单据失败，请核对后再作废。');return;}
    const reopened=p.session.editor.getSnapshot().command.editor?.detail?.document.header;
    if(!reopened||(originalVersion!==null&&reopened.version!==originalVersion)||reopened.status!=='DRAFT'){p.reload('单据已被其他人修改，请核对最新内容后再确认作废。');return;}
   }
   await p.session.editor.submit(intent);
   if(!p.scope.active)return;
   const write=p.session.editor.getSnapshot().command.write;
   if(write.phase==='committed'&&write.result){
    p.view.reload=true;p.session.editor.discardEditor(true);p.onCommitted();
    p.navigate('sales/view/'+encodeURIComponent(write.result.salesId));
   }else if(!['submitting','checking','replaying','uncertain'].includes(write.phase)){
    const reason=p.session.editor.getSnapshot().command.notice??'操作尚未完成，请检查后重试。';
    if(discarded)p.reload(reason);
    else setActionNotice(reason);
   }
  }finally{if(p.scope.active)setActionBusy(false);}
 };
 if(model.phase!=='ready'||!model.proposal){const original=p.model.original;const actions=<><button type="button" className="btn" disabled={busy} onClick={()=>p.navigate('sales')}>返回列表</button><button type="button" className="btn primary" disabled={busy} onClick={()=>p.reload()}>重试读取</button></>;return <>{original?<SalesReadBody detail={original} backAction={exit.back} actions={actions}/>:<section className="tc-workbench tc-editor sale-workbench sale-editor"><div className="tc-head">{exit.back}<h1>销货单</h1><div className="actions">{actions}</div></div></section>}<p role="alert">{actionNotice||p.bannerNotice||model.notice||'单据编辑资料读取未完成，请重试。'}</p><WriteRecovery session={p.session} committed={done}/>{exit.dialog}</>;}

 const original=p.model.original,header=original?.document.header,dirty=p.model.hasDirtyDraft||p.session.editor.hasDirtyDraft;
 const canOperateDraft=!!header&&(p.principal.role!=='SALESPERSON'||header.createdByAccountId===p.principal.accountId);
 const categoryDetail=p.scope.active&&!model.disposed&&model.proposal.matchesIdentity(p.scope)&&original?.document.header.id===p.id&&editor.command.editor?.detail===original?original:null;
 const readHistory=p.session.reader.readHistory;
 return <><HistoricalHallNote evidence={p.model.original?.historicalHallEvidence} differsFromCurrent={p.model.original?.historicalHallEvidence ? p.model.original.historicalHallEvidence.selected_hall_id !== model.proposal?.getSnapshot().draft.hall?.id || p.model.original.historicalHallEvidence.warehouse_id !== model.proposal?.getSnapshot().draft.warehouse?.id : false}/>{model.phase==='ready'&&model.proposal?<SalesProposalForm businessChoice={businessChoice} chooseBusiness={setBusinessChoice} currentEmployeeId={p.session.currentEmployee.id} {...(p.viewProduct?{viewProduct:p.viewProduct}:{})} session={model.proposal} scope={p.scope} productReader={p.productReader} denied={p.denied} number={p.model.original?.document.header.number??p.id} {...(categoryDetail?{savedCategoryDetail:categoryDetail}:{})} busy={busy} backAction={exit.back} notice={actionNotice||p.bannerNotice||model.notice||editor.notice||editor.command.notice} actions={<>{canOperateDraft&&<><button type="button" className="btn sale-delete-action" disabled={busy} onClick={()=>setConfirmAction('VOID')}>作废</button><button type="button" className="btn" disabled={busy||!businessChoice} onClick={()=>{if(businessChoice){p.clearBanner();setActionNotice('');void p.model.save().then(done);}}}>{busy&&!actionBusy?'保存中…':'保存'}</button><button type="button" className="btn primary" disabled={busy||!businessChoice} onClick={()=>setConfirmAction('APPROVE')}>{actionBusy?'审核中…':'审核'}</button></>}{original&&<AsyncLeaf load={loadDocumentOutputActions} scope={p.scope} label="输出功能" pending={<><button className="btn" disabled>导出</button><button className="btn" disabled>打印</button></>}>{DocumentOutputActions=><DocumentOutputActions sourceKey={`${original.document.header.id}:${original.document.header.version}`} {...(!busy&&!dirty&&p.scope.active?{getDocument:()=>salesDocumentOutput(original)}:{})} unavailableReason="请先保存当前修改后再导出或打印"/>}</AsyncLeaf>}{readHistory&&<button type="button" className="btn" disabled={busy} onClick={()=>setHistoryOpen(true)}>操作历史</button>}</>}/>:<p role="alert">{model.notice??'编辑资料尚未就绪。'}</p>}<WriteRecovery session={p.session} committed={done}/>{historyOpen&&readHistory&&<SalesHistory scope={p.scope} id={p.id} reader={{readHistory}} close={()=>setHistoryOpen(false)} denied={p.denied}/>}{confirmAction&&<ConfirmDialog tone={confirmAction==='VOID'?'danger':'normal'} title={confirmAction==='VOID'?'作废这张单吗？':'审核这张单吗？'} confirmLabel={confirmAction==='VOID'?'确认作废':dirty?'保存并审核':'确认审核'} onCancel={()=>setConfirmAction(null)} onConfirm={()=>void runStatusAction()}><p>{confirmAction==='VOID'?`作废后，单据 ${header?.number??''} 不能再修改或审核，但仍可查看。`:dirty?'将先保存当前修改，随后按这张单更新库存和结算记录。':'审核后，会按这张单更新库存和结算记录。'}</p></ConfirmDialog>}{exit.dialog}</>;
}

export function PreservingFactsForm(p:Options&{id:string}){
 const owner=p.session.editor,state=useSyncExternalStore(owner.subscribe,owner.getSnapshot,owner.getSnapshot);
 const detail=state.command.editor?.detail,input=state.input,busy=state.preparing||owner.commands.hasUnresolvedWrite||state.command.write.phase==='committed';
 const exit=useEditExit(p,busy,()=>owner.hasDirtyDraft);
 const done=()=>{const write=owner.getSnapshot().command.write;if(write.phase==='committed'&&write.result){owner.discardEditor(true);p.onCommitted();p.navigate('sales/view/'+encodeURIComponent(write.result.salesId));}};
 if(!detail||!input)return <p role="alert">单据身份或状态已改变，请重新读取。</p>;
 const actions=<><SalesHallReassignment owner={owner} scope={p.scope}/><button className="btn" disabled={busy} onClick={exit.cancel}>取消修改</button><button className="btn primary" disabled={busy||!owner.editable||!owner.hasDirtyDraft} onClick={()=>{void owner.save().then(done);}}>保存</button></>;
 return <><SalesReadBody detail={detail} title="编辑销货单" backAction={exit.back} actions={actions} dateControl={detail.document.header.hallId===null?<span className="tc-arco-date-host"><SourceDate required label="单据日期" value={input.businessDate} disabled={busy||!owner.editable} change={businessDate=>owner.updateInput({...input,businessDate})}/></span>:undefined} noteControl={<input aria-label="备注" placeholder="输入本单备注（可选）" disabled={busy||!owner.editable} value={input.note} onChange={e=>owner.updateInput({...input,note:e.target.value})}/>}/><p role="status">{detail.document.header.hallId===null?'营业厅归属待核；可保留原值修改日期和备注，或明确选择有效厅仓后保存。不会使用登录人营业厅或当前仓库归属补写原值。':'部分价格或付款方式资料尚未明确；当前可保留全部原始事实修改备注。数量、金额及付款方式的修改尚未在此编辑状态开放。'}</p><p role="alert">{state.notice??state.command.notice}</p><WriteRecovery session={p.session} committed={done}/>{exit.dialog}</>;
}
export function createReplicaSalesSession(runtime: ReplicaSession, options: {
  readonly instanceId: string;
  readonly documentListProfile?: 'source-confirmed-ordinary-documents-v1';
  readonly newRequestKey: () => string;
  readonly responsibleStaff?: DocumentResponsibleStaffCapability;readonly responsibleReady?:boolean;
}) {
 if(options.documentListProfile!=='source-confirmed-ordinary-documents-v1')throw new TypeError('Unsupported document list profile.');
  const selection:{row:NormalSalesRow|null}={row:null};
  const presentation:{businessChoice:'SALE'|'RETURN_EXCHANGE'|null;salespersonDefault:{attempted:boolean;touched:boolean;notice:string|null}}={businessChoice:'SALE',salespersonDefault:{attempted:false,touched:false,notice:null}};
  const principal = runtime.auth.getSnapshot().principal;
  if (!principal) throw new Error('An authenticated session is required to open sales.');
  const scope = runtime.reads.createScope(options.instanceId);
  const reader = createSalesHttpReader(runtime.http);
  const current = createCurrentFormHttpReader(runtime.http);
  const ordinary=options.documentListProfile==='source-confirmed-ordinary-documents-v1';
  const viewReader=ordinary ? createSalesHttpReader(runtime.http, 'view-v1') : reader;
  const editReader=ordinary ? createSalesHttpReader(runtime.http, 'edit-v1') : reader;
  const ordinaryReader=createOrdinaryListReader(runtime.http);
  const listReader=ordinaryReader;
  const listQuery=new LatestQuery<SalesListQuery,NormalSalesPage|OrdinarySalesPage>({scope,execute:listReader.readSales});
  let acceptedSequence=0,needsListRefresh=false;
  const stopList=listQuery.subscribe(()=>{
    const state=listQuery.getSnapshot();
    if(ordinary&&state.phase==='success'&&state.success&&state.success.sequence!==acceptedSequence){
      acceptedSequence=state.success.sequence;needsListRefresh=false;
    }
  });
  const list=Object.freeze({list:listQuery,readTotals:listReader.readSalesTotals,dispose:()=>listQuery.dispose()});
  const proposal = new SalesProposalSession(scope, current, runtime.onAccessFailure);
  const editor = new SalesEditorSession({
    scope, principal, reader: editReader, ...(ordinary ? {documentListProfile: options.documentListProfile} : {}),
    client: createSalesCommandHttpClient(runtime.http),
    newRequestKey: options.newRequestKey,
    onAccessFailure: runtime.onAccessFailure,
    existingReader: current,
  });
  let commitRevision=editor.getSnapshot().commitRevision;
  const stopCommands=editor.subscribe(()=>{const revision=editor.getSnapshot().commitRevision;if(ordinary&&revision!==commitRevision){commitRevision=revision;needsListRefresh=true;listQuery.cancel();}});
  const create = new SalesNewDocumentSession({ scope, proposal, editor, onAccessFailure: runtime.onAccessFailure });
  return Object.freeze({ ordinary, get needsListRefresh(){return needsListRefresh;}, scope, reader, readViewDetail:viewReader.readDetail, current, list, proposal, editor, create, selection, presentation, currentEmployee:{id:principal.staffId,name:principal.staffName??null},
    dispose(): void { stopList();stopCommands();selection.row=null;scope.dispose(); create.dispose(); proposal.dispose(); editor.dispose(); list.dispose(); },
  });
}

export type ReplicaSalesSession = ReturnType<typeof createReplicaSalesSession>;

export function salesCanStartFreshCreate(session:ReplicaSalesSession):boolean {
 const state=session.editor.getSnapshot();
 return session.scope.active&&state.command.editor?.mode==='EXISTING'&&state.command.write.phase==='idle'
  &&!state.preparing&&!session.create.getSnapshot().preparing&&session.editor.existingDocument?.getSnapshot().preparing!==true
  &&!session.editor.commands.hasUnresolvedWrite&&!session.editor.hasDirtyDraft&&salesCanLeave(session);
}

export function salesCanLeave(session:ReplicaSalesSession):boolean {
 if(!session.scope.active)return true;
 if(session.editor.getSnapshot().command.write.phase==='committed')return true;
 const proposal=session.proposal.getSnapshot();
 return session.editor.canLeave()&&!session.create.getSnapshot().preparing&&!proposal.dirty&&!proposal.lineEdit&&!Object.values(proposal.entries).flat().some(row=>row.product||row.query.trim());
}
export function salesCanDiscard(session:ReplicaSalesSession){return session.scope.active&&!session.create.getSnapshot().preparing&&!session.editor.getSnapshot().preparing&&!session.editor.commands.hasUnresolvedWrite;}
export function mountSales(host:HTMLElement,route:string,p:Options){
 const root=createRoot(host);
 const canLeave=()=>salesCanLeave(p.session);
 let documentId:string|undefined,invalidAddress=false;
 try {
  if (route.startsWith('sales/view/') || p.existingEdit && route.startsWith('sales/edit/')) documentId=decodeURIComponent(route.split('/').slice(2).join('/'));
 } catch {invalidAddress=true;}
 root.render(invalidAddress?<p role="alert">销货单地址无效。<button type="button" className="btn" onClick={()=>{if(p.scope.active)p.navigate('sales');}}>返回列表</button></p>:route==='sales'?<ListPage {...p}/>:route==='sales/new'&&p.manualCreate?<NewDocument {...p}/>:route.startsWith('sales/edit/')&&p.existingEdit?<EditDocument {...p} id={documentId!}/>:route.startsWith('sales/view/')?<ReadDocument {...p} id={documentId!}/>:<p role="alert">当前版本未开放此销货操作。</p>);
 const canDiscard=()=>p.scope.active&&salesCanDiscard(p.session);
 return {dispose:()=>{root.unmount();p.session.create.cancelPreparation();p.session.editor.suspend();},canLeave:()=>canLeave(),canDiscard,discard:()=>{if(!canDiscard()||!p.session.editor.discardEditor(true)||!p.session.proposal.reset(true))return false;p.onDiscarded();return true;}};
}
