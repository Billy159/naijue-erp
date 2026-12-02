let retrySelected=false;
export function inventoryDrawerModuleMode(requested:'initial'|'retry'):'initial'|'retry'{
 if(requested==='retry')retrySelected=true;
 return retrySelected?'retry':'initial';
}
export function loadInventoryProductDrawerModule(mode:'initial'|'retry'){
 return inventoryDrawerModuleMode(mode)==='retry'
  ? import('../products/inventory-drawer.tsx?inventory-drawer-retry')
  : import('../products/inventory-drawer.tsx');
}
