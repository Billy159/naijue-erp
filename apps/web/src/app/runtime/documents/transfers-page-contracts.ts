import type {AuthenticationPrincipal} from '../../../authentication/contracts.ts';
import type {TransferListViewState} from './transfers-list-state.ts';
import type {HttpQueryError,HttpQueryOptions} from '../../../transport/http-query.ts';
import type {ReplicaTransferSession} from './transfers-session.ts';
import type {ReadScope} from '../../../loading/read-scope.ts';
import type {TransferDetailDto} from '../../../transfers/contracts.ts';
export interface Options{manualCreate:boolean;principal:AuthenticationPrincipal;reset:()=>void;productReader:import('../../../inventory/product-contracts.ts').ProductReadOnlyReader;http:HttpQueryOptions;historyRevision:boolean;newRequestKey:()=>string;session:ReplicaTransferSession;scope:ReadScope;view:TransferListViewState;existingEdit:boolean;denied:(error:HttpQueryError)=>void;navigate:(route:string)=>void;viewProduct?:((product:{id:string;label:string})=>void)}
