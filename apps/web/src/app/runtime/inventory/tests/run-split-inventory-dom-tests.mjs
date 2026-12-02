import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

// source authorization, release readiness or business acceptance.
const here = path.dirname(fileURLToPath(import.meta.url));
const temporary = await mkdtemp(path.join(here, '.split-inventory-dom-'));
const dom = new JSDOM('<!doctype html><button id="anchor">库存格</button><div id="root"></div><dialog id="ledger-dialog"><div id="gold-drawer-content"></div></dialog>', { url: 'https://synthetic.test/', pretendToBeVisual: true });
for (const key of ['window','document','HTMLElement','HTMLInputElement','HTMLSelectElement','HTMLDialogElement','HTMLButtonElement','HTMLIFrameElement','Node','Event','MouseEvent','KeyboardEvent','Element','SVGElement','MutationObserver','ShadowRoot','getComputedStyle','requestAnimationFrame','cancelAnimationFrame']) Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.innerWidth = dom.window.innerWidth; globalThis.innerHeight = dom.window.innerHeight;
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
dom.window.HTMLElement.prototype.scrollTo = () => {};
let root, act;
try {
 const output=path.join(temporary,'entry.mjs');
 await build({entryPoints:[path.join(here,'split-inventory-entry.tsx')],outfile:output,bundle:true,platform:'browser',format:'esm',
  external:['react','react-dom','react-dom/*'],banner:{js:"import {createRequire} from 'node:module';const require=createRequire(import.meta.url);"},
  jsx:'automatic',plugins:[{name:'test-css',setup(b){b.onResolve({filter:/\.css(?:\?inline)?$/},args=>({path:args.path,namespace:'test-css'}));b.onLoad({filter:/.*/,namespace:'test-css'},()=>({contents:'export default "";',loader:'js'}));}}]});
 const m=await import(pathToFileURL(output).href);act=m.act;const h=m.createElement;
 const scope=new m.ReadContext({accountId:m.inventoryActor.accountId,sessionRevision:'1',permissionRevision:'1'}).createScope('SPLIT-TEST');
 const pages=[], totals=[];
 const unused=async()=>{throw Error('Unexpected read');};
 const reader={readInventory:unused,readCandidates:unused,async readPage({parameters}){
  pages.push(parameters.page);
  const {allMatchesTotal,...data}=m.syntheticInventorySnapshot({scope:m.inventoryScope,parameters},401).data;
  return data;
 },readTotal:read=>new Promise((resolve,reject)=>totals.push({read,resolve,reject}))};
 const host=document.querySelector('#root');root=m.createRoot(host);
 await act(async()=>root.render(h(m.StrictMode,null,h(m.InventoryPage,{scope,reader,ledgerDialog:document.querySelector('dialog'),
    outputEnabled:false,productReader:{},outputReader:{},ledgerReader:{},onAccessFailure:unused,onViewProduct:unused,createWorkbook:unused}))));
 const settle=()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,10));});
 const click=async el=>{assert.ok(el);await act(async()=>el.click());await settle();};
 const button=text=>[...host.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
 const page=n=>host.querySelector('[aria-label="第'+n+'页"]');
 assert.deepEqual(pages,[]);
 await click(button('查询'));assert.deepEqual(pages,[1]);assert.equal(totals.length,1);
 assert.match(host.querySelector('.iw-stats').textContent,/合计计算中/);
 await click(page(2));await click(page(3));await click(page(4));
 assert.equal(page(4).getAttribute('aria-current'),'page');
 assert.deepEqual(pages,[1,2,3,4]);assert.equal(totals.length,1);
 await act(async()=>totals[0].reject(Error('timeout')));await settle();
 assert.match(host.querySelector('.iw-stats').textContent,/合计读取失败/);
 assert.equal(page(4).getAttribute('aria-current'),'page');
 await click(button('重试合计'));assert.equal(totals.length,2);assert.equal(pages.length,4);
 await click(button('重置'));assert.equal(totals[1].read.signal.aborted,true);
 assert.deepEqual(pages,[1,2,3,4,1]);assert.equal(totals.length,3);
 const value=q=>({knownQuantity:q,completeness:'complete',unknownCells:0});
 await act(async()=>totals[1].resolve(value('999')));await settle();
 assert.doesNotMatch(host.querySelector('.iw-stats').textContent,/999/);
 assert.match(host.querySelector('.iw-stats').textContent,/合计计算中/);
 await act(async()=>totals[2].resolve(value('-802')));await settle();
 assert.match(host.querySelector('.iw-stats').textContent,/-802/);
 console.log('PASS original React inventory page: clicks 1/2/3/4, no totals on pagination, isolated timeout/retry, stale results rejected');
}finally{
 if(root)await act(async()=>root.unmount());
 dom.window.close();await rm(temporary,{recursive:true,force:true});
}
