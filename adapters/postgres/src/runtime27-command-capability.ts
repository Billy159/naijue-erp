export interface Runtime27CommandCapability {
  readonly profile: 'EXACT27';
  readonly contract: 'STANDARD_RUNTIME27_COMMAND_V1';
  readonly assertReady: (client: object, purpose: 'DOCUMENT_COMMAND' | 'INVENTORY_ADMISSION' | 'CATALOGUE_READ',
    observeLockedCatalogueVisibility?: (visible: boolean) => void) => Promise<void>;
}
export function checkedRuntime27CommandCapability(value: Runtime27CommandCapability): Runtime27CommandCapability {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).length !== 3)
    throw new TypeError('Explicit independently verified runtime27 command capability required');
  if (value.profile !== 'EXACT27' || value.contract !== 'STANDARD_RUNTIME27_COMMAND_V1' || typeof value.assertReady !== 'function')
    throw new TypeError('Closed runtime27 command capability required');
  const verify = value.assertReady;
  return Object.freeze({profile:'EXACT27',contract:'STANDARD_RUNTIME27_COMMAND_V1',async assertReady(client:object,purpose:Parameters<Runtime27CommandCapability['assertReady']>[1], observeLockedCatalogueVisibility?: (visible: boolean) => void) {
    if (!['DOCUMENT_COMMAND','INVENTORY_ADMISSION','CATALOGUE_READ'].includes(purpose)) throw new TypeError('Unreviewed runtime27 purpose');
    const result:unknown=observeLockedCatalogueVisibility === undefined ? await verify(client,purpose) : await verify(client,purpose,observeLockedCatalogueVisibility);
    if(result!==undefined)throw new TypeError('Runtime27 host verification must throw on failure, not return a substitute');
  }});
}
