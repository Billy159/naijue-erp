// Source-contract RED/GREEN candidate only. This is not a browser geometry test.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const frontend=new URL('../../',import.meta.url);
const read=path=>readFileSync(new URL(path,frontend),'utf8');
const form=read('runtime/documents/proposal-form.tsx');
const salesCss=read('styles/shared/sales-editor.css');
const scheme=read('runtime/catalogue/scheme-page.tsx');
const schemeCss=read('styles/shared/product-detail.css');
const inventoryCss=read('styles/shared/inventory-query.css');
const block=(css,selector)=>{
 const start=css.lastIndexOf(selector+'{');
 assert.notEqual(start,-1,'missing rule: '+selector);
 return css.slice(start+selector.length+1,css.indexOf('}',start));
};

test('inventory view is quiet at rest, visible on hover and keyboard focus',()=>{
 assert.match(block(inventoryCss,'body.inventory-workbench .mx-table .mx-view'),/text-decoration:none/);
 assert.match(inventoryCss,/\.mx-view:hover,body\.inventory-workbench \.mx-table \.mx-view:focus-visible\{[^}]*text-decoration:underline/);
});
test('inventory retains real per-row buttons and folded-only summary action, without rowspan',()=>{
 const matrix=read('runtime/inventory/matrix.tsx');
 assert.match(matrix,/folded&&<button className="mx-view" onClick=\{\(\)=>p\.onProduct\(\{id:product\.id,label:product\.code\}\)\}/);
 assert.match(matrix,/<td className="ui-action-cell"><button className="mx-view" onClick=\{\(\)=>p\.onProduct/);
 assert.doesNotMatch(matrix,/rowSpan|rowspan|window\.open|target="_blank"/);
});
test('product code and name use one explicitly scoped product-cell layout',()=>{
 assert.match(form,/sale-product-layout"\+\([^)]*!compactIdentity\?" sale-product-layout-inline"/);
 assert.match(form,/data-sale-compact-identity=\{compactIdentity\?true:undefined\}/);
 assert.match(form,/<strong className="sale-product-code"[^>]*>/);
 assert.match(salesCss,/\.sale-product-layout-inline \.sale-product-input\{flex:0 1 58%;width:58%;min-width:0/);
 assert.match(form,/className="sale-product-input btn sale-product-identity"/);
 assert.match(form,/<span className="sale-product-code" title=\{product\?\.code\}>\{product\?\.code\}<\/span>/);
 assert.match(salesCss,/\.sale-product-layout \.sale-product-input\{[^}]*width:100%;[^}]*min-width:0;[^}]*text-align:left/);
 assert.match(salesCss,/\.sale-product-layout \.sale-product-identity\{[^}]*justify-content:flex-start;[^}]*background:none/);
 assert.match(salesCss,/\.sale-product-layout \.sale-entry-name\{[^}]*max-width:100%;margin:0/);
});
test('selected identity still enters the real product edit, focus and search path',()=>{
 assert.match(form,/if\(line&&!session\.beginLineEdit\(entry\.key\)\)return/);
 assert.match(form,/focusAfterEdit\(event\.currentTarget,null\)/);
 assert.match(form,/input\.sale-product-input['"]/);
 assert.match(form,/control\?\.focus\(\{preventScroll:true\}\)/);
 assert.match(form,/if\(control instanceof HTMLInputElement\)control\.select\(\)/);
 assert.ok(form.includes('onChange={e=>{const raw=e.target.value;setLineQuery({key:entry.key,value:raw});open({key:entry.key,direction,spec:null,line:true});void session.search(raw);}}'));
});
test('return/exchange alone receives a readable single-row quantity column',()=>{
 assert.match(form,/className=\{"sale-lines-table"\+\(exchange\?" sale-return-exchange-table":""\)\}/);
 assert.match(form,/width:exchange&&index===4\?120:width/);
 assert.match(form,/className=\{exchange&&product\?"sale-quantity-control":undefined\}/);
 const baseWidths=form.match(/const widths=\[([\d,]+)\]/)?.[1].split(',').map(Number);
 const returnProductWidth=Number(salesCss.match(/\.sale-return-exchange-table col:first-child\{width:(\d+)px!important\}/)?.[1]);
 assert.equal(baseWidths?.reduce((sum,width)=>sum+width,0),1190);
 assert.equal(returnProductWidth+120,baseWidths[0]+baseWidths[4],
  'the signed quantity column must not widen the table and hide amounts under pinned actions');
 assert.doesNotMatch(salesCss,/\.sale-lines-table\.sale-return-exchange-table\{[^}]*min-width/);
 assert.match(salesCss,/\.sale-quantity-control\{display:flex;align-items:center;gap:4px/);
 assert.match(salesCss,/\.sale-quantity-control>\[data-line-direction\]\{flex:0 0 58px;[^}]*min-width:0;margin:0/);
});
test('direction labels retain signed raw text only for selected products; empty entry projects blank and remains disabled',()=>{
 assert.ok(form.includes('<span data-line-direction>'));assert.ok(form.includes('exchange&&product&&<span data-line-direction>'));
 assert.ok(form.includes(`aria-label="本行数量" disabled={p.busy||!product} value={product?entry.quantity:''} onChange={e=>update({quantity:e.target.value})}`));
 assert.ok(form.includes("className={entry.quantity.startsWith('-')?'negative':''}"));
});
test('current return presentation no longer calls the direction switching helper',()=>{
 assert.doesNotMatch(form,/label="本行方向"|换出/);
 assert.match(form,/<span data-line-direction>\{session.preservesHistoricalSale\?\(entry.quantity.startsWith\('-'\)\?'退回':'销售'\):'退货'\}<\/span>/);
});

test('no global or shadow-select shrink is part of the UI correction',()=>{
 for(const [path,sha] of [
  // Approved acceptance repair changes only reset/async ownership and optional placeholder, not control geometry.
  ['runtime/documents/source-controls.tsx','2f81e52158d1440e2d377c9ebd2fb2be496a49966dd93faa976679034367380b'],
  // Inventory category and warehouse now share the approved popup-header divider; control geometry is unchanged.
  ['runtime/inventory/source-control-css.ts','c611419292093c8d18a7d0323e6a67a451baf69bb8e26a5ce858d37c2b908c8b'],
  ['runtime/common/ui/control-css.ts','91d93d04190ed1a592850a47757bac73a48629e1a76ebbae1a679eeeb8990886'],
 ])assert.equal(createHash('sha256').update(read(path)).digest('hex'),sha,path);
});
test('scheme note follows the actual table, before separate pagination',()=>{
 const tableEnd=scheme.indexOf('</tbody></table></div>');
 const note=scheme.indexOf('<p className="hint spaced pc-scheme-note">');
 const pager=scheme.indexOf('{data && !completeDemoList && <Pager');
 assert.ok(tableEnd>=0&&tableEnd<note&&note<pager,'table → original note → pager');
});
test('short scheme results do not expand a section or auto-push its pager',()=>{
 assert.match(block(schemeCss,'.pc-schemes-page .pc-schemes'),/flex:0 1 auto;min-height:0/);
 assert.match(block(schemeCss,'.pc-schemes-page .pc-settings-pagination'),/flex:none;margin-top:0/);
 assert.match(block(schemeCss,'.pc-schemes-page .pc-schemes .table-scroll'),/min-height:0;max-height:none;overflow:auto/);
});
test('scheme positioning does not replace historical facts with Demo placeholders',()=>{
 assert.ok(scheme.includes('{demo?.rule ?? scheme.ruleDescription}'));
 assert.ok(scheme.includes('<dt>原方案说明</dt><dd>{scheme.ruleDescription}</dd>'));
 assert.ok(scheme.includes("scheme.codeLength === null ? '未知' : `${scheme.codeLength} 位`"));
 assert.ok(scheme.includes("scheme.applicability ?? '未知'"));
 assert.ok(scheme.includes('历史商品使用已确认的条码记录，商品段采用 T+ 存货默认条码完整原值。历史数据已定稿，不自动重新生成条码。新增商品：西服、西裤及其子分类默认使用 2026 方案，其他分类默认使用 2023 方案；手动选择方案时，以所选方案为准。'));
 assert.ok(scheme.includes("fit:'实际SKU版型码',product:'手填系统货号'"));
 assert.ok(scheme.includes("'结构未提供；保留原说明，不按当前规则推断或重建历史条码。'"));
});
