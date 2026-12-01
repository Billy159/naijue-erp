import test from 'node:test';
import assert from 'node:assert/strict';
import {createReplicaPreviewTransport} from '../../runtime-preview-transport.ts';
import {createReplicaSession} from '../common/session.ts';
import {createResponsibleCapability} from './responsible-capability.ts';
import {createReplicaTransferSession} from './transfers-session.ts';
import {qaPrincipal,qaStaff,qaWarehouses,qaProducts,qaCurrentSkus,qaTransferDocuments,qaHistoryDocuments} from '../../qa-reference-fixtures.mts';
import type {DocumentResponsibleStaffCapability} from '../../../../src/application/contracts.ts';
import {entityId} from '../../../../../../packages/domain/src/values.ts';
import type {ReadScope} from '../../../../src/loading/read-scope.ts';

/** Original closed preview provider only; forwarding spy returns original bytes.
 * These prove existing READ contracts, not SAVE capability, PG or browser behavior.
 */
async function fixture(t:{after:(cleanup:()=>void)=>void}, preparation?: (body: string)=>Response){
 const original=createReplicaPreviewTransport(),requests:{path:string;method:string;body:string|null}[]=[];
 const runtime=createReplicaSession({...original.http,fetch:async(input,init)=>{requests.push({path:new URL(input).pathname,method:init.method??'GET',body:typeof init.body==='string'?init.body:null});if(preparation&&new URL(input).pathname==='/api/transfers/prepare-existing'&&typeof init.body==='string')return preparation(init.body);if(preparation&&new URL(input).pathname==='/api/transfers/commands')return Response.json({error:{code:'SYNTHETIC_WRITE_DISABLED'}},{status:501});return original.http.fetch(input,init);}});
 t.after(()=>runtime.dispose());
 assert.equal(await runtime.auth.resolveSession(),true);
 assert.equal(runtime.auth.getSnapshot().phase,'authenticated');
 assert.equal(runtime.auth.getSnapshot().principal?.staffId,qaPrincipal.staffId);
 return {runtime,requests};
}
function read(scope:ReadScope):Parameters<DocumentResponsibleStaffCapability['readCandidates']>[0]{return {identity:scope.identity,routeInstanceId:scope.routeInstanceId,entityId:null,signal:scope.signal,parameters:{search:'',page:1,pageSize:20}};}

test('default responsibility readiness stays closed; explicit readiness constructs the original read capability without dispatch',async(t)=>{
 const {runtime,requests}=await fixture(t),before=requests.length;
 const closed=createReplicaTransferSession(runtime,{instanceId:'responsible-closed',newRequestKey:()=>crypto.randomUUID()});
 const open=createReplicaTransferSession(runtime,{instanceId:'responsible-open',newRequestKey:()=>crypto.randomUUID(),responsibleReady:true});
 t.after(()=>{closed.dispose();open.dispose();});
 assert.equal(closed.workspace.responsibleStaff,undefined);
 assert.equal(Boolean(open.workspace.responsibleStaff),true);
 assert.equal(requests.length,before,'constructing either session must not read or write');
 assert.deepEqual(open.workspace.responsibleStaff!.allowedRoles,['ADMIN','WAREHOUSE','SALESPERSON']);
});

test('saved transfer readiness is independent from new transfers and can read real candidates',async(t)=>{
 const {runtime,requests}=await fixture(t),before=requests.length;
 const draft=createReplicaTransferSession(runtime,{instanceId:'responsible-edit-only',newRequestKey:()=>crypto.randomUUID(),existingTransferResponsibleReady:true});
 t.after(()=>draft.dispose());
 assert.equal(draft.newTransferResponsibleStaff,undefined);
 assert.ok(draft.workspace.responsibleStaff);
 assert.equal(requests.length,before);
 const page=await draft.workspace.responsibleStaff.readCandidates(read(draft.scope));
 assert.ok(page.items.some(item=>item.id===qaStaff[1]!.id));
 assert.deepEqual(requests.slice(before).map(row=>row.path),['/api/staff/query']);
});

test('saved transfer uses the selected real staff in the existing prepared SAVE contract',async(t)=>{
 const original=qaTransferDocuments.find(row=>row.document.header.status==='DRAFT')!;
 // The preview transport lacks the saved-transfer preparation implementation.
 // Stub that response and inspect the normal SAVE request without allowing a write.
 const {runtime,requests}=await fixture(t,body=>{
  const intent=JSON.parse(body),h=original.document.header;
  assert.equal(intent.transferId,h.id);assert.equal(intent.expectedVersion,h.version);
  assert.equal(intent.responsibleStaffId,qaStaff[0]!.id);assert.equal(intent.lines.length,original.document.lines.length);
  return Response.json({expectedVersion:h.version,draft:{header:{id:h.id,number:h.number,businessDate:h.businessDate,
   fromWarehouseId:h.fromWarehouseId,toWarehouseId:h.toWarehouseId,note:h.note,responsibleStaffId:intent.responsibleStaffId},
   lines:original.document.lines}});
 });
 const s=createReplicaTransferSession(runtime,{instanceId:'responsible-edit-save',newRequestKey:()=>crypto.randomUUID(),existingTransferResponsibleReady:true,documentListProfile:'source-confirmed-ordinary-documents-v1'});
 t.after(()=>s.dispose());
 const transferId=entityId('transfer',original.document.header.id);
 assert.equal(await s.workspace.openExisting(transferId),true);
 const edit=s.workspace.prepareExistingDocument();
 assert.ok(edit);await edit.initialize();
 const proposal=edit.getSnapshot().proposal;assert.ok(proposal);
 assert.equal(proposal.getSnapshot().draft.responsible,undefined,'opening a saved draft does not guess a new responsible');
 const before=requests.length,staff=(await s.workspace.responsibleStaff!.readCandidates(read(s.scope))).items.find(row=>row.id===qaStaff[0]!.id)!;
 assert.ok(staff);assert.notEqual(staff.id,original.document.header.responsibleStaffId);
 assert.equal(proposal.selectResponsibleStaff(staff),true);
 // Current preview lacks reliable existing-document SAVE/readback; refuse that write at the fixture boundary.
 assert.equal(await s.workspace.submit('SAVE'),false);
 const sent=requests.slice(before).filter(row=>row.path==='/api/transfers/commands');
 assert.equal(sent.length,1);
 const command=JSON.parse(sent[0]!.body!);
 assert.equal(command.expectedVersion,original.document.header.version);
 assert.equal(command.draft.header.responsibleStaffId,staff.id);
 assert.equal(Object.hasOwn(command.draft.header,'createdByAccountId'),false);
 assert.deepEqual(command.draft.lines.map((row:{id:string;skuId:string;quantity:string})=>[row.id,row.skuId,row.quantity]),original.document.lines.map(row=>[row.id,row.skuId,row.quantity]));
});

test('existing original staff read resolves exact session employee and another real candidate, without changing creator or issuing commands',async(t)=>{
 const {runtime,requests}=await fixture(t),scope=runtime.reads.createScope('responsible-contract');
 const capability=createResponsibleCapability(runtime,scope),before=requests.length,result=await capability.readCandidates(read(scope));
 const exact=result.items.find(item=>item.id===runtime.auth.getSnapshot().principal?.staffId);
 assert.equal(Boolean(exact),true,'default may use only a real candidate matching the current session staff ID');
 assert.equal(typeof exact?.name,'string');assert.notEqual(exact?.name.trim(),'');
 assert.equal(result.items.some(item=>item.id!==exact!.id),true,'editable choice requires another declared employee, not a guessed label');
 assert.deepEqual(Object.keys(exact!).sort(),['id','name'],'private account/credential fields must not leak through selector');
 const sent=requests.slice(before);assert.equal(sent.length,1);assert.equal(sent[0]!.path,'/api/staff/query');
 assert.equal(sent[0]!.method,'POST');assert.equal(JSON.parse(sent[0]!.body!).role,'');
 assert.equal(requests.some(item=>/\/commands(?:\/|$)/.test(item.path)),false);
 assert.equal(runtime.auth.getSnapshot().principal?.accountId,qaPrincipal.accountId);
});

test('mismatched permission identity is rejected before any staff/provider request',async(t)=>{
 const {runtime,requests}=await fixture(t),scope=runtime.reads.createScope('responsible-mismatch'),capability=createResponsibleCapability(runtime,scope),input=read(scope),before=requests.length;
 await assert.rejects(capability.readCandidates({...input,identity:{...scope.identity,permissionRevision:scope.identity.permissionRevision+'-other'}}),error=>error instanceof Error&&'kind'in error&&error.kind==='forbidden');
 assert.equal(requests.length,before);
});

test('disposed responsibility scope cannot read staff or dispatch a hidden retry',async(t)=>{
 const {runtime,requests}=await fixture(t),scope=runtime.reads.createScope('responsible-disposed'),capability=createResponsibleCapability(runtime,scope),input=read(scope);
 scope.dispose();const before=requests.length;
 await assert.rejects(capability.readCandidates(input),error=>error instanceof Error&&'kind'in error&&error.kind==='aborted');
 assert.equal(requests.length,before);
});

test('new transfers retain a real chosen or cleared responsible staff through prepare, SAVE and ordinary readback without changing creator',async(t)=>{
 for(const mode of ['manual','default','clear'] as const)await t.test(mode,async(st)=>{
  const {runtime,requests}=await fixture(st);
  const s=createReplicaTransferSession(runtime,{instanceId:'new-transfer-'+mode,newRequestKey:()=>crypto.randomUUID(),newTransferResponsibleReady:true,documentListProfile:'source-confirmed-ordinary-documents-v1'});
  st.after(()=>s.dispose());
  const {proposal}=s,readScope=runtime.reads.createScope('new-transfer-reader');st.after(()=>readScope.dispose());
  assert.equal(s.workspace.responsibleStaff,undefined,'preview must not grant staff editing to older documents');
  const page=await s.newTransferResponsibleStaff!.readCandidates(read(readScope));
  const current=page.items.find(row=>row.id===s.currentEmployee.id)!,other=page.items.find(row=>row.id===qaStaff[1]!.id)!;
  assert.ok(current);assert.ok(other);assert.notEqual(current.id,other.id);
  assert.ok(proposal.applyDefaultResponsibleStaff(current,s.currentEmployee.id!,proposal.getSnapshot().draft));
  assert.equal(proposal.getSnapshot().dirty,false,'just opening does not dirty a new document');
  assert.deepEqual(proposal.getSnapshot().draft.responsible,current);
  if(mode==='manual')assert.ok(proposal.selectResponsibleStaff(other));
  if(mode==='clear')assert.ok(proposal.clearResponsibleStaff());
  for(const [index,direction] of ['FROM','TO'].entries()){
   await proposal.openPicker(direction as 'FROM'|'TO');assert.ok(await proposal.select(qaWarehouses[index]!.id));
  }
  const product=qaProducts[0]!,sku=qaCurrentSkus().find(row=>row.productId===product.id)!;
  await proposal.openPicker('PRODUCT');
  if(mode==='manual'){
   assert.ok(await proposal.selectPendingProduct(product.id));
   assert.ok(proposal.selectPendingSpec('color',sku.colorId));
   assert.ok(proposal.selectPendingSpec('fit',sku.fitId));
   assert.ok(proposal.setPendingQuantity(sku.id,'2'));
   assert.equal(proposal.hasSpecificationInputs,true,'native proposal / manual SKU path');
  }else{
   assert.ok(await proposal.select(product.id));assert.ok(await proposal.select(sku.id));
   assert.equal(proposal.hasSpecificationInputs,false,'prebuilt SKU / scan-compatible create path');
  }
  const saved=await s.create.save();assert.ok(saved,JSON.stringify([s.create.getSnapshot().notice,s.workspace.getSnapshot().write.phase,s.workspace.getSnapshot().notice]));
  const write=s.workspace.getSnapshot().write;
  assert.equal(write.phase,'committed');
  const transferId=write.result!.transferId;
  const detail=await s.reader.readDetail({...read(readScope),parameters:{transferId}});
  const expected=mode==='manual'?other:mode==='default'?current:null;
  assert.equal(detail.document.header.responsibleStaffId,expected?.id??null);
  assert.equal(detail.references.responsibleName,expected?.name??null);
  assert.equal(detail.document.header.createdByAccountId,qaPrincipal.accountId);
  assert.notEqual(detail.document.header.createdByAccountId,other.id);
  assert.equal(detail.document.lines[0]!.skuId,sku.id);
  const original=qaTransferDocuments[0]!;
  const unchanged=await s.reader.readDetail({...read(readScope),parameters:{transferId:entityId('transfer',original.document.header.id)}});
  assert.equal(unchanged.document.header.responsibleStaffId,original.document.header.responsibleStaffId);
  assert.equal(unchanged.references.responsibleName,original.references.responsibleName);
  const history=qaHistoryDocuments.find(row=>row.kind==='transfers')!.document;
  const historical=await runtime.http.fetch(runtime.http.origin+'/api/imported-history/transfers/detail/query',{
   method:'POST',credentials:'same-origin',body:JSON.stringify({documentId:history.documentId,linePage:1,linePageSize:20,settlementPage:1,settlementPageSize:20}),
  });
  assert.equal(historical.status,200);
  const old=(await historical.json()).document;
  assert.equal(old.responsibleStaffId,null);assert.equal(old.responsibleName,null);
  assert.ok(requests.some(call=>call.path==='/api/transfers/commands'));
 });
});

test('undeclared staff ID stays rejected instead of being persisted or rewritten to the creator',async(t)=>{
 const {runtime}=await fixture(t);
 const post=(path:string,body:unknown)=>runtime.http.fetch(runtime.http.origin+'/api'+path,{method:'POST',credentials:'same-origin',body:JSON.stringify(body)});
 const sku=qaCurrentSkus()[0]!,proposal={businessDate:'2026-11-22',fromWarehouseId:qaWarehouses[0]!.id,toWarehouseId:qaWarehouses[1]!.id,note:null,lines:[{skuId:sku.id,quantity:'1'}]};
 const unknown='00000000-0000-4000-8000-999999999999';
 const prepared=await post('/transfers/prepare-create',{...proposal,responsibleStaffId:unknown});
 assert.equal(prepared.status,400);
 const failed=await post('/transfers/commands',{action:'SAVE',expectedVersion:null,requestKey:'responsible.unknown',proposal:{...proposal,transferId:null,responsibleStaffId:unknown,lines:[{...proposal.lines[0],existingLineId:null}]}});
 assert.equal(failed.status,400);
 const receipt=await runtime.http.fetch(runtime.http.origin+'/api/transfers/receipts/responsible.unknown',{method:'GET',credentials:'same-origin'});
 assert.equal(receipt.status,404);
});
