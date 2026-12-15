import { isV2ManagedRoute, resolveV2TargetUrl } from '../v2/app/route-registry-core.ts';

export async function startReplicaProductionHost() {
 if (location.pathname === '/' && isV2ManagedRoute(location.hash)) {
  window.location.replace(resolveV2TargetUrl(location.hash));
  return { dispose() {} };
 }
 if (location.pathname.startsWith('/m/replenish/')) {
  const token = decodeURIComponent(location.pathname.slice('/m/replenish/'.length).split('/')[0] ?? '');
  const { mountPublicReplenishMobile } = await import('./runtime/documents/replenishment-mobile-public.tsx');
  return mountPublicReplenishMobile(token);
 }
 if (location.pathname.startsWith('/m/photo/')) {
  const raw = location.pathname.slice('/m/photo/'.length).split('/')[0] ?? '';
  let token = '';
  try { token = decodeURIComponent(raw); } catch { token = ''; }
  const { mountPublicProductPhotoMobile } = await import('./runtime/products/product-photo-mobile-public.tsx');
  return mountPublicProductPhotoMobile(token);
 }
 const [
  { createReplicaSession, mountNormalReplica, createReplicaWorkbook },
  { configureReplicaStyleAssetBase, prepareReplicaCommonStyles, prepareReplicaStyles },
  { parseProductionHostAssets, parseExact35ProductionHostConfiguration },
 ] = await Promise.all([
  import('./runtime/entry.tsx'),
  import('./runtime-styles.ts'),
  import('../production-host/configuration.ts'),
 ]);
 const element=document.getElementById('naijue-erp-production-configuration');
 if(element?.tagName!=='SCRIPT'||element.getAttribute('type')!=='application/json'||!element.textContent||element.textContent.length>16_384)throw new TypeError('Public production configuration is missing.');
 const payload:unknown=JSON.parse(element.textContent);
 if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).length!==2||!Object.hasOwn(payload,'configuration')||!Object.hasOwn(payload,'assets'))throw new TypeError('Invalid public configuration.');
 const value=payload as {configuration:unknown;assets:unknown};
 const configuration=parseExact35ProductionHostConfiguration(value.configuration, location.origin);parseProductionHostAssets(value.assets);
 if(location.protocol!=='https:'||location.origin!==configuration.http.origin)throw new TypeError('Production requires its configured same-origin HTTPS.');
 configureReplicaStyleAssetBase(configuration.assets.basePath);
 const sharedArco=document.head.querySelector<HTMLLinkElement>('link[rel="stylesheet"][href$="/source-styles/arco.css"]');
 if(!sharedArco?.sheet)throw new Error('Shared interface stylesheet unavailable.');
 const startup=new AbortController();let owner:ReturnType<typeof mountNormalReplica>|undefined,disposed=false;
 const required=(selector:string)=>{const node=document.querySelector<HTMLElement>(selector);if(!node)throw new Error('Missing copied host '+selector);return node;};
 const ledger=document.getElementById('gold-drawer');if(!(ledger instanceof HTMLDialogElement))throw new Error('Missing native ledger host.');
 const mount=()=>{const session=createReplicaSession({...configuration.http,fetch:globalThis.fetch.bind(globalThis)});return mountNormalReplica({session,routes:configuration.routes,newRequestKey:()=>crypto.randomUUID(),inventory:{ledgerDialog:ledger,createWorkbook:createReplicaWorkbook},catalogue:{onChanged:()=>{}},page:required('#page'),sidebarHost:required('#v2-sidebar-host'),app:required('.app'),transportMode:'same-origin-https',prepareRoute:prepareReplicaStyles});};
 const hide=()=>{startup.abort();owner?.dispose();owner=undefined;};
 const show=(event:PageTransitionEvent)=>{if(!disposed&&event.persisted&&!owner)owner=mount();};
 window.addEventListener('pagehide',hide);window.addEventListener('pageshow',show);
 try {await prepareReplicaCommonStyles(startup.signal);if(!startup.signal.aborted){owner=mount();document.documentElement.removeAttribute('data-replica-starting');document.getElementById('replica-startup')?.remove();document.getElementById('replica-startup-style')?.remove();}}
 catch(error){window.removeEventListener('pagehide',hide);window.removeEventListener('pageshow',show);throw error;}
 return {dispose(){if(disposed)return;disposed=true;window.removeEventListener('pagehide',hide);window.removeEventListener('pageshow',show);hide();}};
}
void startReplicaProductionHost().catch(()=>{
 const status=document.getElementById('replica-startup')??document.getElementById('page');
 if(status){status.replaceChildren();status.setAttribute('role','alert');const message=document.createElement('span');message.textContent='系统资源未能加载，请重新加载后重试。';const retry=document.createElement('a');retry.href=location.href;retry.textContent='重新加载';status.append(message,retry);}
});
