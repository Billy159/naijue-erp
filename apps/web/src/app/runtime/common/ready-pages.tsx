import type {ReadScope} from '../../../loading/read-scope.ts';
import type {ReadyPageOptions,Navigate,PrepareRoute,FeatureRuntime} from './feature-contracts.ts';
import {createSalesFeature} from '../documents/sales-feature.ts';
import {createTransfersFeature} from '../documents/transfers-feature.ts';
import {createPurchasesFeature} from '../documents/purchases-feature.tsx';
import {createReplenishmentFeature} from '../documents/replenishment-feature.tsx';
import {createInventoryFeature} from '../inventory/feature.ts';
import {createProductsFeature} from '../products/feature.ts';
import {createCatalogueFeature} from '../catalogue/feature.ts';
import {createLabelsFeature} from '../labels/feature.tsx';
import {createSettingsFeature} from '../settings/feature.tsx';
import {createFinanceFeature} from '../finance/feature.tsx';
import {createDispatchReferenceFeature} from '../dispatch/feature.tsx';
export type {ReadyPageOptions,MountedReplicaPage} from './feature-contracts.ts';

export function createReadyPageMounts(options:ReadyPageOptions,navigate:Navigate,prepareRoute?:PrepareRoute){
 const catalogue=createCatalogueFeature(options),inventory=createInventoryFeature(options,navigate);
 const dispatchReference=createDispatchReferenceFeature(options,navigate);
 const sales=createSalesFeature(options,navigate),transfers=createTransfersFeature(options,navigate),purchases=createPurchasesFeature(options,navigate),replenishments=createReplenishmentFeature(options,navigate);
 const products=createProductsFeature(options,navigate,prepareRoute,catalogue,inventory);
 const labels=createLabelsFeature(options);
 const finance=createFinanceFeature(options,navigate);
 const features:FeatureRuntime[]=[catalogue,inventory,dispatchReference,sales,transfers,purchases,replenishments,products,labels,finance];
 const hasUnresolvedWrite=()=>features.some(feature=>feature.hasUnresolvedWrite());
 const settings=createSettingsFeature(options,hasUnresolvedWrite);features.push(settings);
 const select=(route:string)=>route.startsWith('finance/')||route==='settings/finance-categories'?finance:route==='dispatch-reference'?dispatchReference:route==='sales'||route.startsWith('sales/')?sales:route==='transfer'||route.startsWith('transfer/')?transfers:route==='purchase'||route.startsWith('purchase/')?purchases:route==='replenish'||route.startsWith('replenish/')?replenishments:route==='inventory'?inventory:route==='label-printing'?labels:route==='products'||route.startsWith('products/')?products:['product-categories','product-settings','barcode-schemes'].includes(route)?catalogue:settings;
 return {prepare:(route:string)=>select(route).prepare(route),mount:(host:HTMLElement,route:string,scope:ReadScope)=>select(route).mount(host,route,scope),hasUnresolvedWrite,retainedCatalogueCommands:catalogue.retainedCommands,dispose(){for(const feature of features)feature.dispose();}};
}
