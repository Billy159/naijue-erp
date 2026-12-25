import type { QueryRead } from '../loading/latest-query.ts';
import type {AuthenticationController} from '../authentication/model.ts';
import type {HttpQueryOptions} from '../transport/http-query.ts';
import type {ReadScope} from '../loading/read-scope.ts';
import {createStaffSettingsHttpReader} from '../staff-settings/http-client.ts';
import {createCurrentFormHttpReader} from '../current-form/http-reader.ts';
import {HttpQueryError} from '../transport/http-query.ts';
import {effectiveOperationalRole} from '../../../../packages/domain/src/roles.ts';

export interface DocumentResponsibleStaffQuery {
  readonly search: string;
  readonly page: number;
  readonly pageSize: 20;
}

export interface DocumentResponsibleStaffPage {
  readonly page: number;
  readonly pageSize: 20;
  readonly total: number;
  readonly items: readonly { readonly id: string; readonly name: string }[];
}

export interface DocumentResponsibleStaffCapability {
  readonly allowedRoles?: readonly ('ADMIN' | 'WAREHOUSE' | 'SALESPERSON')[];
  readonly readCandidates: (read: QueryRead<DocumentResponsibleStaffQuery>) => Promise<DocumentResponsibleStaffPage>;
}

interface ResponsibleCapabilitySession {
 readonly http: HttpQueryOptions;
 readonly auth: Pick<AuthenticationController, 'getSnapshot'>;
}

export function createResponsibleCapability(session:ResponsibleCapabilitySession,parent:ReadScope):DocumentResponsibleStaffCapability{
 const staff=createStaffSettingsHttpReader(session.http),current=createCurrentFormHttpReader(session.http);
 return Object.freeze({allowedRoles:Object.freeze(['ADMIN','WAREHOUSE','SALESPERSON'] as const),async readCandidates(read:Parameters<DocumentResponsibleStaffCapability['readCandidates']>[0]){
  const role=()=>{const auth=session.auth.getSnapshot();if(read.signal.aborted)throw new HttpQueryError('aborted','QUERY_ABORTED');if(auth.phase!=='authenticated'||!auth.principal)throw new HttpQueryError('unauthenticated','UNAUTHENTICATED');const op=effectiveOperationalRole(auth.principal);if(!parent.active||read.identity.accountId!==parent.identity.accountId||read.identity.sessionRevision!==parent.identity.sessionRevision||read.identity.permissionRevision!==parent.identity.permissionRevision||auth.principal.accountId!==parent.identity.accountId||!(op==='ADMIN'||op==='WAREHOUSE'||op==='SALESPERSON'))throw new HttpQueryError('forbidden','FORBIDDEN');return op;};
  const before=role();let page:DocumentResponsibleStaffPage;
  if(before==='ADMIN'){const result=await staff.readList({...read,parameters:{search:read.parameters.search,page:read.parameters.page,pageSize:20,employmentStatus:'在职',role:'',hallId:null,loginStatus:''}});page={page:result.page,pageSize:20,total:result.total,items:result.items.map(item=>({id:item.id,name:item.name}))};}
  else{const result=await current.readSalesReferences({kind:'salesperson',hallId:null,search:read.parameters.search,page:read.parameters.page,pageSize:20},read.signal),total=Number(result.exactTotal);if(!Number.isSafeInteger(total))throw new TypeError('Employee reference count exceeds the original selector boundary.');page={page:result.page,pageSize:20,total,items:result.items.map(item=>({id:item.id,name:item.name}))};}
  if(role()!==before)throw new HttpQueryError('forbidden','FORBIDDEN');return page;
 }});
}
