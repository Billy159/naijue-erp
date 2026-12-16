import {AsyncLeaf} from '../common/async-leaf.tsx';
import {FullCategoryTags} from './category-tags.tsx';
import {salesQuantitySummary,salesExchangeSummary,salesDraftCategories,unchangedSalesCategorySummary} from '../../../documents/sales-detail-summary.ts';
import type {SalesDetailDto} from '../../../sales/contracts.ts';
import { useState, useRef, useEffect, useId, useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import type { SalesProposalSession, SalesProposalEntry, SalesProposalLine, SalesProposalSnapshot } from '../../../current-form/sales-proposal.ts';
import { salesProposalMoney, salesProposalMoneyInputDisplay, salesProposalHasMixedQuantities, mixedSalesDiscountNotice, salesProposalLineSelection, salesProposalPriceDisplay, salesProposalNeedsZeroConfirmation, productReferencePrice, effectiveLineEditProduct, isNonRetailCustomer, isExplicitZeroSettlementRow, salesProposalCreditStatus, salesProposalBelowMinimumLines } from '../../../current-form/sales-proposal.ts';
import { salesBusinessMode } from '../../../current-form/sales-business-mode.ts';
import { salesInputMoney } from '../../../sales/commands/form-model.ts';
import type { ProductReadOnlyReader } from '../../../inventory/product-contracts.ts';
import type { ReadScope } from '../../../loading/read-scope.ts';
import type { HttpQueryError } from '../../../transport/http-query.ts';
import { SourceDate, SourceSingle } from './source-controls.tsx';
import { ProposalReference, ProposalPopup, ProposalTrigger } from './proposal-picker.tsx';
import { ConfirmDialog } from '../common/confirm-dialog.tsx';

import {salesPaymentSummary} from '../../../documents/sales-payment-summary.ts';
export {salesPaymentSummary} from '../../../documents/sales-payment-summary.ts';
type Direction='IN'|'OUT';
type Spec='color'|'fit'|'size';
type Target={key:string;direction:Direction;spec:Spec|null;line:boolean};
const widths=[270,100,122,84,80,95,90,108,99,142];
const labels=['款号／商品名称','颜色','版型','尺码','数量','参考零售价','折扣','成交单价','金额','操作'];
const specLabels={color:'颜色',fit:'版型',size:'尺码'};
const loadScanner=()=>import('./sales-scanner.tsx');
export function SalesProposalForm(p:{session:SalesProposalSession;scope:ReadScope;productReader:ProductReadOnlyReader;denied:(error:HttpQueryError)=>void;actions:ReactNode;backAction?:ReactNode;number?:string;savedCategoryDetail?:SalesDetailDto;busy:boolean;notice?:string|null;successNotice?:string|null;viewProduct?:(product:{id:string;label:string})=>void;currentEmployeeId?:string;hideWholesalePrices?:boolean;businessChoice?:'SALE'|'RETURN_EXCHANGE'|null;chooseBusiness?:(value:'SALE'|'RETURN_EXCHANGE'|null)=>void;onSalespersonIntent?:()=>void;registerScanCloser?:((close:()=>void)=>void);onScanPendingChange?:((count:number)=>void)}) {
 const session=p.session,state=useSyncExternalStore(session.subscribe,session.getSnapshot,session.getSnapshot),d=state.draft;
 const [scanner,setScanner]=useState<{controller:import('../../../components/document-scan-controller.ts').DocumentScanController;direction:Direction;anchor:HTMLElement}|null>(null),scannerRef=useRef<typeof scanner>(null);
 const scanPending=useRef(p.onScanPendingChange);scanPending.current=p.onScanPendingChange;
 const restoreScanFocus=()=>{document.body.classList.remove('transfer-scan-open');const anchor=scannerRef.current?.anchor;if(anchor?.isConnected)anchor.focus({preventScroll:true});};
 const failScanner=()=>{scannerRef.current?.controller.dispose();scanPending.current?.(0);restoreScanFocus();};
 const closeScanner=()=>{failScanner();scannerRef.current=null;setScanner(null);};
 const retryScanner=()=>{const prior=scannerRef.current;if(!prior||!session.matchesIdentity(p.scope)||session.getSnapshot().disposed)return false;prior.controller.dispose();const next={controller:session.createScanner(prior.direction),direction:prior.direction,anchor:prior.anchor};scannerRef.current=next;setScanner(next);return true;};
 useLayoutEffect(()=>{p.registerScanCloser?.(closeScanner);return()=>{scannerRef.current?.controller.dispose();scannerRef.current=null;scanPending.current?.(0);p.registerScanCloser?.(()=>{});};},[session]);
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
 const [paymentNotice,setPaymentNotice]=useState(''),[hallSyncNotice,setHallSyncNotice]=useState(''),[focusedDiscount,setFocusedDiscount]=useState(false),[priceMenu,setPriceMenu]=useState<{key:string;top?:number;bottom?:number;left:number;maxHeight:number}|null>(null);
 const openPriceMenu=(key:string,el:HTMLInputElement)=>{const rect=el.getBoundingClientRect(),left=Math.max(8,Math.min(rect.right-224,window.innerWidth-232)),below=Math.max(0,window.innerHeight-rect.bottom-12),above=Math.max(0,rect.top-12),up=below<300&&above>below,maxHeight=Math.max(120,Math.min(320,up?above:below));setPriceMenu(up?{key,bottom:window.innerHeight-rect.top+4,left,maxHeight}:{key,top:rect.bottom+4,left,maxHeight});};
 useEffect(()=>{if(!priceMenu)return;const dismiss=(e:Event)=>{if(e.type==='scroll'&&e.target instanceof HTMLElement&&e.target.closest('.sale-price-popover'))return;setPriceMenu(null);};window.addEventListener('scroll',dismiss,true);window.addEventListener('resize',dismiss);return()=>{window.removeEventListener('scroll',dismiss,true);window.removeEventListener('resize',dismiss);};},[priceMenu]);
 const [lineQuery,setLineQuery]=useState<{key:string;value:string}|null>(null);
 const [confirm,setConfirm]=useState<{text:string;title:string;confirmLabel?:string;secondaryLabel?:string;apply:()=>void;onSecondary?:()=>void}|null>(null);
 const [undoLine,setUndoLine]=useState<{line:SalesProposalLine;index:number;expectedDraft:SalesProposalSnapshot['draft'];label:string}|null>(null);
 useEffect(()=>{if(!undoLine)return;const timer=window.setTimeout(()=>setUndoLine(null),5000);return()=>window.clearTimeout(timer);},[undoLine]);
 useEffect(()=>{if(!undoLine)return;if(p.busy||state.lineEdit||state.draft!==undoLine.expectedDraft)setUndoLine(null);},[p.busy,state.lineEdit,state.draft,undoLine]);
 useEffect(()=>{setUndoLine(null);},[session]);
 const mode=salesBusinessMode(d.businessType),exchange=mode==='RETURN_EXCHANGE'||session.preservesHistoricalSale,section:Direction=exchange?'IN':'OUT';
 const pricing=[...d.lines.map(row=>state.lineEdit?.original===row?{...state.lineEdit,product:effectiveLineEditProduct(state.lineEdit)}:row),
  ...Object.values(state.entries).flat().sort((a,b)=>(a.order??0)-(b.order??0)).flatMap(entry=>entry.product?[{...entry,product:entry.product}]:[])];
 const discountZero=/^0+(?:\.0{1,2})?$/.test(d.orderDiscount.trim());
 const mixedDiscountBlocked=!session.allowsSignedSaleRows&&pricing.some(row=>row.quantity.startsWith('-'))&&discountZero;
 const units=salesQuantitySummary(pricing),money=salesProposalMoney({...d,lines:pricing});
 const creditStatus=salesProposalCreditStatus(d,money);
 const nonRetail=isNonRetailCustomer(d.customer);
 const belowMinLines=salesProposalBelowMinimumLines(d,state.entries,state.lineEdit);
 const showBelowMinWarning=belowMinLines.length>0&&(!!p.hideWholesalePrices||!nonRetail);
 const formatCreditLimit=(minor:bigint)=>{const raw=salesInputMoney(minor.toString());const [w,f='00']=raw.split('.');const grouped=w!.replace(/\B(?=(\d{3})+(?!\d))/g,',');return f==='00'?`¥${grouped}`:`¥${grouped}.${f}`;};
 const hasSavedWholesaleSnapshot=!!p.number&&!p.hideWholesalePrices&&!!d.customer?.priceTier&&d.customer.priceTier!=='retail_price'&&d.lines.some(row=>!!row.sourceLine);
 const tableLabels=hasSavedWholesaleSnapshot?labels.map((label,i)=>i===5?'参考价':label):labels;
 const formatBalance=(minor:bigint)=>minor>0n?'欠款 ¥'+salesInputMoney(minor.toString()):minor<0n?'预存 ¥'+salesInputMoney((-minor).toString()):'¥0.00';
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
 const linkWarehouse=async(notifySync=false,sharedAttempt?:number)=>{
  const hall=session.getSnapshot().draft.hall;
  if(p.busy||!p.scope.active||!hall||session.getSnapshot().draft.warehouse)return;
  const attempt=sharedAttempt??++warehouseRead.current;
  if(attempt!==warehouseRead.current)return;
  await session.openPicker('warehouse');
  const next=session.getSnapshot(),picker=next.picker;
  if(attempt!==warehouseRead.current||warehouseBusy.current||!p.scope.active||next.disposed||next.draft.hall?.id!==hall.id||next.draft.warehouse||picker?.kind!=='warehouse'||picker.phase!=='ready')return;
  const recommended=picker.result?.recommendationAvailability==='AVAILABLE'?(picker.result.items??[]).filter(row=>'isRecommended'in row&&row.isRecommended===true):[];
  if(recommended.length===1&&'hallId'in recommended[0]!&&recommended[0]!.hallId===hall.id){
   const ok=await session.select(recommended[0]!.id);
   if(ok&&notifySync&&attempt===warehouseRead.current)setHallSyncNotice(`出库仓已同步为 ${recommended[0]!.name}`);
  }else session.closePicker();
 };
 const syncSalespersonCustomer=async(sharedAttempt?:number)=>{
  const hall=session.getSnapshot().draft.hall;
  if(!p.hideWholesalePrices||p.busy||!p.scope.active||!hall)return;
  const attempt=sharedAttempt??++warehouseRead.current;
  if(attempt!==warehouseRead.current)return;
  await session.openPicker('customer');
  const next=session.getSnapshot(),picker=next.picker;
  if(attempt!==warehouseRead.current||warehouseBusy.current||!p.scope.active||next.disposed||next.draft.hall?.id!==hall.id||picker?.kind!=='customer'){return;}
  if(picker.phase!=='ready'){session.closePicker();if(attempt===warehouseRead.current)setHallSyncNotice('默认零售客户读取失败，请点击客户栏「重试」。');return;}
  const items=(picker.result?.items??[]).filter((row):row is import('../../../../../../packages/application/src/current-form-ports.ts').CurrentSalesReferenceItem=>'paymentMethodId'in row);
  if(items.length===1){
   if(next.draft.customer?.id!==items[0]!.id)await session.select(items[0]!.id);
   else session.closePicker();
  }else{
   session.closePicker();
   if(next.draft.customer)session.clearReference('customer');
   if(attempt===warehouseRead.current)setHallSyncNotice('当前营业厅未配置默认零售客户，请联系管理员在「营业厅与仓库」中设置。');
  }
 };
 const spCustSyncedHall=useRef<string|null>(null);
 useEffect(()=>{
  if(!p.hideWholesalePrices||!d.hall||d.customer||p.busy||!p.scope.active||state.picker){
   if(d.customer||!d.hall)spCustSyncedHall.current=null;
   return;
  }
  if(spCustSyncedHall.current===d.hall.id)return;
  const hallIdForSync=d.hall.id;
  const timer=window.setTimeout(()=>{
   const snap=session.getSnapshot();
   if(!p.scope.active||snap.disposed||snap.picker||snap.draft.customer||snap.draft.hall?.id!==hallIdForSync)return;
   spCustSyncedHall.current=hallIdForSync;
   void syncSalespersonCustomer(++warehouseRead.current);
  },250);
  return()=>window.clearTimeout(timer);
 },[p.hideWholesalePrices,d.hall?.id,d.customer?.id,p.busy,p.scope.active,state.picker,session]);
 const pick=(key:string,kind:'hall'|'salesperson'|'customer'|'warehouse')=><ProposalReference session={session} picker={state.picker} active={reference===key&&!p.busy&&p.scope.active} label={{hall:'营业厅',salesperson:'营业员',customer:'客户',warehouse:'出库仓'}[kind]} selected={d[kind]} disabled={p.busy||!p.scope.active} {...((kind==='warehouse'||kind==='customer')&&!d.hall?{optionLabel:row=>row.hallName?`${row.name}（${row.hallName}）`:row.name}:{})} {...(kind==='customer'&&p.hideWholesalePrices&&d.hall?{notFoundContent:'当前营业厅未配置默认零售客户，请联系管理员设置'}:{})} clear={()=>{warehouseRead.current++;setHallSyncNotice('');if(kind==='salesperson')p.onSalespersonIntent?.();session.clearReference(kind);}} {...(kind==='salesperson'&&p.currentEmployeeId?{recommendedId:p.currentEmployeeId}:{})} {...(kind==='hall'?{select:async(id:string)=>{const prevHall=session.getSnapshot().draft.hall,hadPreviousHall=!!prevHall&&prevHall.id!==id;const hadWarehouse=!!session.getSnapshot().draft.warehouse;setHallSyncNotice('');const ok=await session.select(id);if(ok){setReference('');if(prevHall?.id!==id&&p.hideWholesalePrices&&session.getSnapshot().draft.customer)session.clearReference('customer');const clearedWarehouse=hadPreviousHall&&hadWarehouse&&!session.getSnapshot().draft.warehouse;const attempt=++warehouseRead.current;void (async()=>{await linkWarehouse(clearedWarehouse,attempt);if(attempt===warehouseRead.current&&p.hideWholesalePrices)await syncSalespersonCustomer(attempt);})();}return ok;}}:{})} {...(kind==='warehouse'?{select:async(id:string)=>{const hadHall=!!session.getSnapshot().draft.hall;setHallSyncNotice('');const ok=await session.select(id);if(ok){setReference('');if(!hadHall&&p.hideWholesalePrices){if(session.getSnapshot().draft.customer)session.clearReference('customer');void syncSalespersonCustomer(++warehouseRead.current);}}return ok;}}:{})} {...(kind==='customer'?{select:async(id:string)=>{const hadHall=!!session.getSnapshot().draft.hall;setHallSyncNotice('');const after=async(ok:boolean)=>{if(ok&&!hadHall&&session.getSnapshot().draft.hall&&!session.getSnapshot().draft.warehouse)void linkWarehouse(false,++warehouseRead.current);};if(p.hideWholesalePrices||!session.customerTierChangeRequiresPrompt(id)){const ok=await session.select(id);await after(ok);return ok;}const apply=session.prepareCustomerChange(id);if(!apply)return false;setReference('');setConfirm({title:'按新客户价格等级重算单价吗？',text:'新客户的默认价格等级与原客户不同。选择「按新客户重算」会更新已录入商品的参考价与成交单价；选择「保留原价」则维持当前单价不变；取消则不切换客户。',confirmLabel:'按新客户重算',secondaryLabel:'保留原价',apply:()=>{void apply(true).then(after);},onSecondary:()=>{void apply(false).then(after);}});return false;}}:{})} open={()=>{warehouseRead.current++;setHallSyncNotice('');if(kind==='salesperson')p.onSalespersonIntent?.();setReference(key);setTarget(null);void session.openPicker(kind);}} close={close}/>;
 const focusDealPrice=(rowKey:string)=>{
  requestAnimationFrame(()=>{
   if(!p.scope.active)return;
   const tr=form.current?.querySelector<HTMLTableRowElement>(`tr[data-entry-row="${CSS.escape(rowKey)}"]`);
   const priceInput=tr?.querySelector<HTMLInputElement>('input[aria-label="本行成交单价"]');
   if(priceInput&&!priceInput.disabled){priceInput.focus({preventScroll:true});priceInput.select();}
  });
 };
 const open=(next:Target)=>{warehouseRead.current++;if(!p.number){setActiveRow(next.key);if(!next.line&&!next.spec)session.finalizeEntriesBefore(next.direction,next.key);}setTarget(next);setReference('');if(next.line)void session.openLinePicker(next.key,next.spec?'sku':'product');else void session.openEntryPicker(next.direction,next.spec?'sku':'product',next.key);};
 const popup=(next:Target,selection:Pick<SalesProposalEntry,'color'|'fit'|'size'|'defaultFit'>)=><ProposalTrigger visible={target?.key===next.key&&target.spec===next.spec&&target.line===next.line&&!!state.picker} close={close} {...(next.spec?{spec:true}:{})} popup={()=>state.picker?<ProposalPopup owner={pickerOwner(next.key)} session={session} picker={state.picker} {...(next.spec?{spec:next.spec,selection}:{})} scope={p.scope} productReader={p.productReader} denied={p.denied} {...(!next.line&&next.spec==='size'?{chooseMultiple:ids=>{const res=session.selectMultipleSizes(ids);if(res.ok){close();focusDealPrice(res.firstKey??next.key);}}}:{})} choose={id=>{if(next.spec){const res=session.selectSpecWithAutoComplete(next.spec,id);if(res.completed)focusDealPrice(next.key);}else {setLineQuery(null);void session.selectProductWithAutoSpecs(id).then(res=>{if(res.completed)focusDealPrice(next.key);});}}}/>:<></>}><button type="button" className={'mx-spec-picker'+(next.spec&&selection[next.spec]?' has-value':'')} aria-haspopup="listbox" aria-expanded={target?.key===next.key&&target.spec===next.spec&&!!state.picker} disabled={p.busy} data-sale-edit-field={next.spec??undefined} aria-label={next.spec?specLabels[next.spec]:'选择商品'} onClick={()=>{if(target?.key===next.key&&target.spec===next.spec&&target.line===next.line&&state.picker)close();else open(next);}}><span>{next.spec?(selection[next.spec]?.name??{color:'颜色',fit:'版型',size:'尺码'}[next.spec]): '改选商品'}</span><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2 4 4 4 4-4"/></svg></button></ProposalTrigger>;
 const zero=(apply:()=>void)=>setConfirm({title:'按 0 元录入吗？',text:'这条明细的单价是 0 元，不算赠品，审核时仍会计入库存变动。',apply});
 const lineAmount=(row:Pick<SalesProposalLine,'product'|'quantity'|'dealPrice'|'pricingRule'|'discount'|'isGift'|'zeroConfirmed'>)=>salesProposalMoney({...d,orderDiscount:'0.00',settlements:[],lines:[{...row,key:'display'}]})?.grossMinor;
 const row=(originalEntry:SalesProposalEntry|SalesProposalLine,direction:Direction,line:boolean)=>{
  const editing=line&&state.lineEdit?.key===originalEntry.key?state.lineEdit:null;
  const entry=editing?{...editing,product:effectiveLineEditProduct(editing),key:originalEntry.key,order:null,query:editing.product.code}:originalEntry;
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
   <td><div className={exchange&&product?"sale-quantity-control":undefined}>{exchange&&product&&<span data-line-direction>{session.preservesHistoricalSale?(entry.quantity.startsWith('-')?'退回':'销售'):'退货'}</span>}<input className={entry.quantity.startsWith('-')?'negative':''} inputMode="numeric" aria-label="本行数量" disabled={p.busy||!product} value={product?entry.quantity:''} onChange={e=>update({quantity:e.target.value})}/></div></td><td className="sale-num sale-muted">{product?productReferencePrice(product)??'':''}</td>
   <td>{product&&<input inputMode="decimal" aria-label="本行折扣" value={visiblePrice.discount} disabled={p.busy||entry.isGift===true} placeholder="折扣" onChange={e=>update({pricingRule:'DISCOUNT',discount:e.target.value,zeroConfirmed:false})}/>}</td>
   <td>{(()=>{
    const canShowPriceMenu=!p.hideWholesalePrices&&nonRetail&&!!product&&entry.isGift!==true&&!p.busy&&((product.wholesalePrices&&product.wholesalePrices.length>0)||product.lastDealPrice!=null);
    const isHistoryMatch=canShowPriceMenu&&product?.lastDealPrice!=null&&visiblePrice.dealPrice===product.lastDealPrice&&!!product.lastDealDate;
    const inputEl=<input inputMode="decimal" aria-label="本行成交单价" placeholder="待填写" disabled={p.busy||!product||entry.isGift===true} value={visiblePrice.dealPrice} onFocus={e=>{if(canShowPriceMenu)openPriceMenu(entry.key,e.currentTarget);}} onClick={e=>{if(canShowPriceMenu)openPriceMenu(entry.key,e.currentTarget);}} onBlur={()=>{setPriceMenu(cur=>cur?.key===entry.key?null:cur);}} onKeyDown={e=>{if(e.key==='Escape'&&priceMenu?.key===entry.key){e.stopPropagation();setPriceMenu(null);}}} onChange={e=>update({dealPrice:e.target.value,pricingRule:'UNIT_PRICE',zeroConfirmed:false})}/>;
    if(!canShowPriceMenu)return inputEl;
    const popover=priceMenu?.key===entry.key&&typeof document!=='undefined'?createPortal(<div className="sale-price-popover" role="listbox" aria-label="批发价快捷选择" style={{left:priceMenu.left,maxHeight:priceMenu.maxHeight,...(priceMenu.top!==undefined?{top:priceMenu.top}:{bottom:priceMenu.bottom})}}><div className="sale-price-popover-head"><span>价格档位</span><span>单价</span></div>{product!.lastDealPrice!=null&&<button type="button" role="option" className="sale-price-option is-history" onMouseDown={e=>{e.preventDefault();update({dealPrice:product!.lastDealPrice!,pricingRule:'UNIT_PRICE',zeroConfirmed:false});setPriceMenu(null);}}><span>历史成交价{product!.lastDealDate?` (${product!.lastDealDate})`:''}</span><strong>¥{product!.lastDealPrice}</strong></button>}{(product!.wholesalePrices??[]).map(opt=><button type="button" role="option" key={opt.tier} className="sale-price-option" onMouseDown={e=>{e.preventDefault();update({dealPrice:opt.price,pricingRule:'UNIT_PRICE',zeroConfirmed:false});setPriceMenu(null);}}><span>{opt.label}</span><strong>¥{opt.price}</strong></button>)}<div className="sale-price-popover-foot">点击选用 · 也可直接手填</div></div>,document.body):null;
    return <div className="sale-price-field">{inputEl}{isHistoryMatch&&<div className="sale-ref-fallback">历史价 {product!.lastDealDate}</div>}{popover}</div>;
   })()}</td><td className="sale-num">{product?display(lineAmount({...entry,product})):''}</td>
   <td className="ui-action-cell">{editing?<div className="tc-row-actions sale-row-actions mx-actions"><button type="button" className="btn sale-link" onClick={()=>{if(session.confirmLineEdit())close();}}>确认</button><button type="button" className="btn sale-link" onClick={()=>{session.cancelLineEdit();setLineQuery(null);close();}}>取消</button></div>:product&&<span className="tc-row-actions sale-row-actions sale-fixed-line-actions"><button type="button" className="btn sale-link" data-document-product disabled={p.busy||!p.viewProduct} title={p.viewProduct?undefined:'商品资料入口尚未接入'} onClick={()=>p.viewProduct?.({id:product.id,label:product.code+' '+product.name})}>查看</button><button type="button" className="btn sale-link" aria-pressed={entry.isGift===true} disabled={p.busy} onClick={()=>update({isGift:!entry.isGift,zeroConfirmed:false})}>{entry.isGift?'取消赠品':'赠品'}</button><button type="button" className="btn sale-link" disabled={p.busy} onClick={()=>{if(line){const idx=d.lines.findIndex(item=>item.key===entry.key);const removed=d.lines[idx];if(session.removeLine(entry.key)&&removed){const sel=salesProposalLineSelection(removed);setUndoLine({line:removed,index:idx,expectedDraft:session.getSnapshot().draft,label:[removed.product.code,sel.color?.name,sel.size?.name].filter(Boolean).join(' / ')});}}else session.clearEntry(direction,entry.key);}}>删除</button><span className="sale-line-extra-actions">{entry.isGift===null&&<button type="button" className="btn sale-link" disabled={p.busy} onClick={()=>update({isGift:false})}>确认普通商品</button>}{salesProposalNeedsZeroConfirmation({...entry,product})&&<button type="button" className="btn sale-link" disabled={p.busy} onClick={()=>zero(()=>update({zeroConfirmed:true}))}>确认零价</button>}</span></span>}</td></tr>;
 };
 const rows=d.settlements.length?d.settlements:[null];
 const focusPayment=(index:number,kind:'paymentMethod'|'paymentAccount')=>{const row=document.querySelector<HTMLElement>(`[data-funds-row="${index}"]`),origin=document.activeElement;if(!row||origin!==document.body&&!row.contains(origin))return;requestAnimationFrame(()=>{if(!p.scope.active||!row.isConnected||document.activeElement!==origin&&document.activeElement!==document.body)return;const label=`第${index+1}笔${kind==='paymentMethod'?'资金账户':exchange?'退款金额':'收款金额'}`;const roots:ParentNode[]=[row,...Array.from(row.querySelectorAll('*')).flatMap(node=>node.shadowRoot?[node.shadowRoot]:[])];for(const root of roots){const control=root.querySelector<HTMLElement>(`[aria-label="${label}"]`),target=control instanceof HTMLInputElement?control:control?.querySelector<HTMLInputElement>('input');if(target&&!target.disabled){target.focus({preventScroll:true});break;}}});};
 const paymentSummary=pricing?.length||d.settlements.length?salesPaymentSummary(money):'';
 return <section ref={form} className="tc-workbench tc-editor sale-workbench sale-editor"><div className="tc-head sale-head">{p.backAction}<h1>{p.number?'销货单':'新增销货单'}</h1><span className="tc-status" data-document-status="pending">未审核</span><span id="sale-save-state" className="sale-muted">{state.lineEdit?'· 正在改选，待确认':state.dirty?'· 有未保存修改':p.number?'· 已保存':'· 未保存'}</span><div className="actions">{p.actions}</div></div>
  <div className="tc-doc-header sale-doc-header"><div className="tc-gold-doc-fields sale-doc-fields"><label className="tc-gold-field sale-date-field"><span className="sale-field-label">单据日期 <span className="ui-required">*</span></span><span className="tc-arco-date-host"><SourceDate required label="单据日期" value={d.businessDate} disabled={p.busy} change={businessDate=>session.setHeader({businessDate})}/></span></label>
  <label className="tc-gold-field"><span className="sale-field-label">业务类型 <span className="ui-required">*</span></span><SourceSingle placeholder="请选择" label="业务类型" value={p.businessChoice===undefined?mode:p.businessChoice??'SALE'} clearable={false} items={[{value:'SALE',label:'销售'},{value:'RETURN_EXCHANGE',label:'退货'}]} disabled={p.busy||session.preservesHistoricalSale} change={raw=>{if(!raw)return;const value=raw==='SALE'?'SALE':'RETURN_EXCHANGE';const apply=()=>{closeScanner();if(session.setBusinessMode(value))p.chooseBusiness?.(value);close();};if(d.lines.length||Object.values(state.entries).some(rows=>rows.some(row=>row.product)))setConfirm({title:'切换业务类型吗？',text:'切换后，商品数量的正负会跟着变。请重新核对。',apply});else apply();}}/></label>
  {(['hall','salesperson','customer','warehouse'] as const).map(kind=><label className="tc-gold-field" key={kind}><span className="sale-field-label">{{hall:'营业厅',salesperson:'营业员',customer:'客户',warehouse:'出库仓'}[kind]} <span className="ui-required">*</span></span>{kind==='customer'&&p.hideWholesalePrices?<div className="sale-locked-customer" title={d.customer?.name??'本营业厅默认零售客户'}><span>{d.customer?.name??(d.hall?'未获取默认零售客户':'请先选择营业厅')}</span>{d.hall&&!d.customer&&!p.busy&&<button type="button" className="btn sale-link" onClick={()=>{spCustSyncedHall.current=null;setHallSyncNotice('');void syncSalespersonCustomer(++warehouseRead.current);}}>重试</button>}</div>:pick(kind,kind)}</label>)}
  <div className="tc-gold-entry-actions"><button type="button" className="btn primary" disabled={p.busy||!!state.lineEdit||session.preservesHistoricalSale} title={session.preservesHistoricalSale?'历史单据暂不支持扫码录入':session.canScan?undefined:'扫码暂不可用'} onClick={event=>{close();const value={controller:session.createScanner(section),direction:section,anchor:event.currentTarget};scannerRef.current?.controller.dispose();scannerRef.current=value;setScanner(value);}}>扫码录入</button></div>
  <label className="tc-gold-field tc-gold-meta sale-number-field"><span className="sale-field-label">单号</span><strong className="sale-number-value">{p.number??'保存后生成'}</strong></label>
  <div className={'tc-gold-field sale-balance-field'+(creditStatus.showBalance?'':' is-hidden-placeholder')} aria-hidden={!creditStatus.showBalance}><span className="sale-field-label sale-balance-label"><span>客户余额</span>{creditStatus.creditLimitMinor!==null&&<span className="sale-credit-meta">额度 {formatCreditLimit(creditStatus.creditLimitMinor)}</span>}</span><div className="sale-due-value"><strong className={creditStatus.overLimit?'is-overlimit':undefined}>{formatBalance(creditStatus.balanceMinor)}</strong>{creditStatus.overLimit&&<span className="sale-overlimit-badge">超出信用额度</span>}</div></div>
  <div className="tc-gold-field sale-payment-field"><span className="sale-field-label sale-payment-label"><span>{exchange?'退款':'收款'}{p.hideWholesalePrices&&<> <span className="ui-required">*</span></>}</span>{!p.hideWholesalePrices&&nonRetail&&!exchange&&<span className="sale-credit-meta">挂账填 0</span>}</span><div className="sale-payment-rows">{rows.map((payment,index)=>{const isZeroRow=!p.hideWholesalePrices&&!d.isCutoffHistory&&!!payment&&isExplicitZeroSettlementRow(payment);return <div className="sale-payment-row" key={index} data-funds-row={index}>{(['paymentMethod','paymentAccount'] as const).map(kind=><ProposalReference key={kind} session={session} picker={state.picker} active={reference===index+kind} label={`第${index+1}笔${kind==='paymentMethod'?'支付方式':'资金账户'}`} placeholder={kind==='paymentMethod'?'支付方式':'资金账户'} selected={kind==='paymentMethod'?payment?.method??null:payment?.account??null} disabled={p.busy||isZeroRow||kind==='paymentAccount'&&!payment?.method} account={kind==='paymentAccount'} afterSelect={()=>focusPayment(index,kind)} {...(payment?{clear:()=>session.clearReference(kind,payment.key)}:{})} open={()=>{warehouseRead.current++;setPaymentNotice('');setReference(index+kind);setTarget(null);void session.openPaymentPicker(payment?.key??null,kind);}} close={close}/>)}<input aria-label={`第${index+1}笔${exchange?'退款金额':'收款金额'}`} inputMode="decimal" placeholder={(p.hideWholesalePrices||nonRetail)&&!exchange?'待填写':'0.00'} disabled={p.busy} value={payment?(payment.direction==='REFUND'?'-':'')+payment.amount:((p.hideWholesalePrices||nonRetail)&&!exchange?'':'0.00')} onChange={e=>{setPaymentNotice('');session.updateSignedSettlement(payment?.key??null,e.target.value);}}/><span className="sale-payment-actions">{index===rows.length-1&&rows.length<3&&<button type="button" className="btn sale-link" disabled={p.busy||!payment||isZeroRow} onClick={()=>setPaymentNotice(session.addSettlement()?'':session.getSnapshot().notice??'请先填写有效金额，再添加下一笔。')}>添加</button>}{payment&&rows.length>1&&<button type="button" className="btn sale-link" disabled={p.busy} onClick={()=>{setPaymentNotice('');session.removeSettlement(payment.key);}}>删除</button>}</span></div>;})}</div>{paymentSummary&&<small className={'sale-payment-balance '+(money?.balanced?'is-settled':'is-under')}>{paymentSummary}</small>}{paymentNotice&&<small role="alert">{paymentNotice}</small>}</div>
  </div></div>{hallSyncNotice&&<p className="sale-muted" role="status">{hallSyncNotice}</p>}{showBelowMinWarning&&<div className={'sale-minprice-warning'+(p.hideWholesalePrices?' is-blocking':'')} role={p.hideWholesalePrices?'alert':'status'}>{belowMinLines.map(item=>`第 ${item.lineIndex} 行（${item.productLabel}）成交单价 ¥${item.dealPrice} 低于最低售价 ¥${item.minimumPrice}`).join('；')}。{p.hideWholesalePrices?'可先点击「保存」存为草稿，需仓库人员或管理员审核通过。':'请确认价格无误后再保存或审核。'}</div>}{creditStatus.overLimit&&<div className="sale-credit-overlimit" role="status">当前{formatBalance(creditStatus.balanceMinor)} + 本单挂账 ¥{salesInputMoney(creditStatus.thisUnpaidMinor.toString())} = 预计总欠款 ¥{salesInputMoney(creditStatus.projectedDebtMinor.toString())}，已超出该客户销售信用额度（¥{salesInputMoney(creditStatus.creditLimitMinor!.toString())}），仍可直接审核，请注意控制应收风险。</div>}<label className="sale-note-row"><span className="sale-field-label">备注</span><input aria-label="备注" placeholder="输入本单备注（可选）" disabled={p.busy} value={d.note} onChange={e=>session.setHeader({note:e.target.value})}/></label>{p.successNotice&&<div id="sale-success" role="status">{p.successNotice}</div>}<div id="sale-error" role="alert">{[p.notice,state.errors.join('；'),state.notice].filter(Boolean).join('；')}</div>
  <section className="sale-entry-section" data-business-section="unified"><div className="tc-section-head sale-section-head"><strong>商品明细</strong>{inlineScanNote&&<span role="status">{inlineScanNote}</span>}{undoLine&&!p.busy&&<span role="status" className="sale-undo-bar">已删除「{undoLine.label}」 <button type="button" className="btn sale-link" disabled={p.busy} onClick={()=>{if(p.busy)return;session.restoreLine(undoLine.line,undoLine.index,undoLine.expectedDraft);setUndoLine(null);}}>撤回</button></span>}</div><div className="sale-lines" id="sale-lines"><table data-sale-proposal-lines className={"sale-lines-table"+(exchange?" sale-return-exchange-table":"")}><colgroup>{widths.map((width,index)=><col key={index} style={{width:exchange&&index===4?120:width}}/>)}</colgroup><thead><tr>{tableLabels.map(label=><th key={label} className={label==='操作'?'ui-action-cell':undefined}>{label}</th>)}</tr></thead><tbody>{d.lines.map(line=>row(line,line.quantity.startsWith('-')?'IN':'OUT',true))}{(['IN','OUT'] as const).flatMap(direction=>state.entries[direction].filter(entry=>entry.product||entry.query.trim()||direction===section).map(entry=>({entry,direction}))).sort((a,b)=>(a.entry.order??Number.MAX_SAFE_INTEGER)-(b.entry.order??Number.MAX_SAFE_INTEGER)).map(({entry,direction})=>row(entry,direction,false))}</tbody></table></div></section>
  <footer id="sale-summary" className="tc-foot tc-gold-footer sale-summary">{!exchange&&<div className="sale-summary-detail"><strong>{pricing?new Set(pricing.map(row=>row.product.id)).size:'—'}款 {units?.quantity??'—'}件</strong>{units&&units.giftQuantity!=='0'&&<span>其中赠品{units.giftQuantity}件</span>}<FullCategoryTags summary={unchangedSalesCategorySummary(p.savedCategoryDetail,state)??salesDraftCategories(pricing)}/></div>}{exchange?<div className="sale-summary-primary"><strong>退回 {units?.incoming??'—'}件</strong>{session.preservesHistoricalSale&&<strong>销售 {units?.outgoing??'—'}件</strong>}<strong>{money?.netDueMinor==null?'差额':salesExchangeSummary(money.netDueMinor)}</strong></div>:<div className="sale-summary-primary"><strong>销售金额 {display(money?.grossMinor,'¥')}</strong><label className="sale-footer-discount"><span>整单优惠 / 抹零</span><input aria-label="整单优惠 / 抹零" inputMode="decimal" disabled={p.busy||mixedDiscountBlocked} value={focusedDiscount?d.orderDiscount:salesProposalMoneyInputDisplay(d.orderDiscount)} onFocus={focusDiscount} onBlur={()=>setFocusedDiscount(false)} onChange={e=>session.setHeader({orderDiscount:e.target.value})}/></label><strong>应结 {display(money?.netDueMinor,'¥')}</strong></div>}</footer>
  {confirm&&<ConfirmDialog title={confirm.title} {...(confirm.confirmLabel?{confirmLabel:confirm.confirmLabel}:{})} {...(confirm.secondaryLabel&&confirm.onSecondary?{secondaryLabel:confirm.secondaryLabel,onSecondary:()=>{confirm.onSecondary?.();setConfirm(null);}}:{})} onCancel={()=>setConfirm(null)} onConfirm={()=>{confirm.apply();setConfirm(null);}}><p>{confirm.text}</p></ConfirmDialog>}
  {scanner&&<AsyncLeaf load={loadScanner} scope={p.scope} label="扫码录入" close={closeScanner} failed={failScanner} retry={retryScanner}>{Scanner=><Scanner onPendingChange={count=>scanPending.current?.(count)} controller={scanner.controller} session={session} direction={scanner.direction} anchor={scanner.anchor} {...(p.number?{number:p.number}:{})} busy={p.busy} close={closeScanner}/>}</AsyncLeaf>}
 </section>;
}
