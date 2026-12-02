import { requireDomain } from '../../../packages/domain/src/errors.ts';
import { entityId } from '../../../packages/domain/src/values.ts';
import { SALES_NATIVE_FACT_MAX_LINES, SALES_NATIVE_FACT_QUERY_BATCH_SIZE } from '../../../packages/application/src/sales-native-facts.ts';
import { checkedRuntime27CommandCapability } from '../../../packages/application/src/runtime27-command-capability.ts';
import type { Runtime27CommandCapability } from '../../../packages/application/src/runtime27-command-capability.ts';
import type { NativeCatalogueCompletenessVerifier, NativeSalesFactQuery } from './sales-native-facts.ts';
import type { PgSalesClient } from './sales-unit-of-work.ts';
import { requestHash } from '../../../packages/application/src/request-hash.ts';
import type { MaintenanceCompletion } from '../../../packages/application/src/maintenance-commit-ports.ts';
import { readDocumentAppendEvidence } from './maintenance-command-unit-of-work.ts';
import type { DocumentAppendEvidence } from './maintenance-command-unit-of-work.ts';
import { assertProductEvidencePendingCapacity } from './catalogue-completeness.ts';
import { safeStandard27CapacitySnapshot } from './standard27-product-create-capacity.ts';

const complete=(condition:unknown,message:string):void=>requireDomain(condition,'NATIVE_CATALOGUE_FACTS_UNAVAILABLE',message);
export function createStandardCatalogue27TransactionProof(client: PgSalesClient, capability: Runtime27CommandCapability,
  assertActive:()=>void): Readonly<StandardCatalogue27TransactionProof> {
  const runtime=checkedRuntime27CommandCapability(capability);
  if(typeof client?.query!=='function'||typeof assertActive!=='function')throw new TypeError('Original client and transaction guard required');
  const active=()=>{const result:unknown=assertActive();if(result!==undefined)throw new TypeError('Transaction guard cannot return success substitute');};
  const query:NativeSalesFactQuery=async(sql,values)=>{active();const result=await client.query(sql,values);active();return result;};
  let reuseLocks = true;
  let lockedProductIds: readonly string[] = [], lockedSkuIds: readonly string[] = [];
  let lockedSkuProducts: readonly ReturnType<typeof entityId<'product'>>[] = [];
  async function checkLockedBatch(ids: readonly string[], locked: readonly string[], missing: string): Promise<boolean> {
    const hit = reuseLocks && ids.length === locked.length && ids.every((id, index) => id === locked[index]);
    let visible: boolean | undefined;
    await runtime.assertReady(client, 'CATALOGUE_READ', hit ? current => { visible = current; } : undefined);
    active();
    complete(visible !== false, missing);
    return visible === true;
  }
  const verifier:NativeCatalogueCompletenessVerifier=Object.freeze({async assertComplete(context:Parameters<NativeCatalogueCompletenessVerifier['assertComplete']>[0]) {
    active();complete(context.query===query,'Business catalogue requires its original transaction query');
    const ids=[...new Set(context.productIds.map(v=>entityId('product',v)))].sort();
    complete(ids.length>0&&ids.length<=SALES_NATIVE_FACT_MAX_LINES,'Bounded nonempty product set required');
    if(await checkLockedBatch(ids,lockedProductIds,'Visible retained product required'))return;
    for(let offset=0;offset<ids.length;offset+=SALES_NATIVE_FACT_QUERY_BATCH_SIZE){
      const batch=ids.slice(offset,offset+SALES_NATIVE_FACT_QUERY_BATCH_SIZE);
      const rows=(await query(`/* business-catalogue27:products */ SELECT p.id AS product_id FROM naijue_erp.product p
        WHERE p.id=ANY($1::uuid[]) AND p.deleted_at IS NULL ORDER BY p.id FOR SHARE OF p`,[batch])).rows;
      const found=new Set<string>();
      for(const row of rows){complete(typeof row.product_id==='string'&&batch.includes(row.product_id as typeof batch[number])&&!found.has(row.product_id),'Missing, foreign or repeated product');found.add(row.product_id as string);}
      complete(found.size===batch.length,'Visible retained product required');
    }
    if(reuseLocks && ids.length<=SALES_NATIVE_FACT_QUERY_BATCH_SIZE)lockedProductIds=ids;
  }});
  const assertExistingSkus=async(skuIds:readonly string[]):Promise<void>=>{
    active();const ids=[...new Set(skuIds.map(v=>entityId('sku',v)))].sort();
    complete(ids.length>0&&ids.length<=SALES_NATIVE_FACT_MAX_LINES,'Bounded nonempty SKU set required');
    if (await checkLockedBatch(ids, lockedSkuIds, 'Visible SKU and its actual product required')) {
      await verifier.assertComplete({ query, productIds: lockedSkuProducts });
      active();
      return;
    }
    const products=new Set<ReturnType<typeof entityId<'product'>>>();
    for(let offset=0;offset<ids.length;offset+=SALES_NATIVE_FACT_QUERY_BATCH_SIZE){
      const batch=ids.slice(offset,offset+SALES_NATIVE_FACT_QUERY_BATCH_SIZE);
      const rows=(await query(`/* business-catalogue27:skus */ SELECT s.id AS sku_id,p.id AS product_id FROM naijue_erp.sku s
        JOIN naijue_erp.product p ON p.id=s.product_id AND p.deleted_at IS NULL
        WHERE s.id=ANY($1::uuid[]) ORDER BY s.id FOR SHARE OF s,p`,[batch])).rows;
      const found=new Set<string>();
      for(const row of rows){complete(typeof row.sku_id==='string'&&batch.includes(row.sku_id as typeof batch[number])&&!found.has(row.sku_id),'Missing, foreign or repeated SKU');
        complete(typeof row.product_id==='string','Actual visible SKU product required');found.add(row.sku_id as string);products.add(entityId('product',row.product_id as string));}
      complete(found.size===batch.length,'Visible SKU and its actual product required');
    }
    const productIds=[...products];
    await verifier.assertComplete({query,productIds});active();
    if (reuseLocks && ids.length <= SALES_NATIVE_FACT_QUERY_BATCH_SIZE) {
      lockedSkuIds = ids;
      lockedSkuProducts = productIds;
    }
  };
  const baselines=new Map<string,number>(), admitted=new Map<string,string>(), appended=new Set<string>();
  const captureDocumentAppendBaseline=async(productIds:readonly string[])=>{
    reuseLocks=false;
    active();const ids=[...new Set(productIds.map(id=>entityId('product',id)))].sort();
    complete(ids.length>0 && ids.length===productIds.length && ids.every(id=>!baselines.has(id)),'Unique original product baseline required');
    await verifier.assertComplete({query,productIds:ids});
    const rows=(await query(`/* business-catalogue27:append-baseline */ SELECT id,version FROM naijue_erp.product
      WHERE id=ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY id FOR UPDATE`,[ids])).rows;
    const found=new Set<string>();for(const row of rows){complete(typeof row.id==='string'&&ids.includes(row.id as typeof ids[number])&&!found.has(row.id)
      &&typeof row.version==='number'&&Number.isInteger(row.version)&&row.version>0&&row.version<2147483647,'Exact original locked product version required');found.add(row.id as string);baselines.set(row.id as string,row.version as number);}
    complete(found.size===ids.length,'Complete locked product baseline required');active();
  };
  const assertPendingCapacity=async(input:MaintenanceCompletion)=>{
    active();const p=safeStandard27CapacitySnapshot(input) as MaintenanceCompletion;
    complete(p.kind==='PRODUCT'&&p.action==='EDIT'&&p.oldVersion!==null&&p.newVersion===p.oldVersion+1&&baselines.get(p.targetId)===p.oldVersion&&!appended.has(p.targetId), 'Original locked product version required');
    const fingerprint=requestHash(p),prior=admitted.get(p.operationId);complete(prior===undefined||prior===fingerprint,'Pending append operation changed');
    assertProductEvidencePendingCapacity({count:0,bytes:0},p.beforeValues,p.afterValues);admitted.set(p.operationId,fingerprint);active();
  };
  const registerDocumentAppend=(proof:DocumentAppendEvidence)=>{
    active();const {completion}=readDocumentAppendEvidence(proof,client);
    complete(baselines.get(completion.targetId)===completion.oldVersion&&!appended.has(completion.targetId)&&admitted.get(completion.operationId)===requestHash(completion),'Original same-client admitted append required');
    appended.add(completion.targetId);
  };
  return Object.freeze({query,verifier,assertExistingSkus,captureDocumentAppendBaseline,assertPendingCapacity,registerDocumentAppend});
}

export interface StandardCatalogue27TransactionProof {
 readonly query:NativeSalesFactQuery;readonly verifier:NativeCatalogueCompletenessVerifier;
 assertExistingSkus(skuIds:readonly string[]):Promise<void>;
 captureDocumentAppendBaseline(productIds:readonly string[]):Promise<void>;
 assertPendingCapacity(completion:MaintenanceCompletion):Promise<void>;
 registerDocumentAppend(proof:DocumentAppendEvidence):void;
}
