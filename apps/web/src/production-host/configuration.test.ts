import test from 'node:test';
import assert from 'node:assert/strict';
import {parseExact35ProductionHostConfiguration,parseProductionHostConfiguration,productionAssetUrl,releaseAssetReference,serializeHostConfiguration} from './configuration.ts';

const candidate='/__naijue_candidate/replica-private-01/api';
const configuration=(basePath:string='/api')=>({kind:'naijue-erp-production-host',http:{origin:'https://synthetic.test',basePath},assets:{basePath:'/assets/replica-test/'},session:{verifyOnMount:true},routes:{inventory:true,sales:true,transfers:true}});

test('production API configuration preserves only the original and exact registered candidate prefix',()=>{
 for(const prefix of ['/api',candidate]){
  const source=configuration(prefix),parsed=parseProductionHostConfiguration(source);
  assert.equal(parsed.http.basePath,prefix);assert.equal(parsed.http.origin,'https://synthetic.test');assert.equal(parsed.session.verifyOnMount,true);
  source.http.basePath='/changed';assert.equal(parsed.http.basePath,prefix);assert.ok(Object.isFrozen(parsed.http));
  assert.equal(productionAssetUrl(parsed,'application.js'),'https://synthetic.test/assets/replica-test/application.js');
 }
 assert.equal(parseProductionHostConfiguration(configuration()).http.basePath,'/api');
});

test('no other candidate, arbitrary URL/path, trailing slash, encoded separator or query is accepted',()=>{
 for(const basePath of [undefined,null,'','api','/api/','/other/api','/__naijue_candidate/replica-private-02/api',candidate+'/',candidate+'?x=1',candidate+'#part',candidate+'/extra','/__naijue_candidate/replica-private-01%2fapi','/x/../api','//other.test/api','https://other.test/api','https://synthetic.test'+candidate]){
  assert.throws(()=>parseProductionHostConfiguration({...configuration(),http:{origin:'https://synthetic.test',basePath}}));
 }
});

test('candidate prefix retains canonical HTTPS, verify-on-mount and original route/configuration guards',()=>{
 for(const basePath of ['/api',candidate]){
  for(const origin of ['http://synthetic.test','https://synthetic.test/','https://synthetic.test/path','https://synthetic.test?x=1','https://synthetic.test#part','https://user:pass@synthetic.test'])assert.throws(()=>parseProductionHostConfiguration({...configuration(basePath),http:{origin,basePath}}));
  assert.throws(()=>parseProductionHostConfiguration({...configuration(basePath),session:{verifyOnMount:false}}));
  assert.throws(()=>parseProductionHostConfiguration({...configuration(basePath),routes:{inventory:true,sales:false,transfers:true,salesManualCreate:true}}));
  assert.throws(()=>parseProductionHostConfiguration({...configuration(basePath),http:{origin:'https://synthetic.test',basePath,credentials:'omit'}}));
  assert.throws(()=>parseProductionHostConfiguration({...configuration(basePath),role:'ADMIN'}));
 }
});


test('history revision is an explicit per-document presentation switch, never implied by edit',()=>{
 const base=configuration();
 assert.equal(parseProductionHostConfiguration({...base,routes:{...base.routes,salesExistingEdit:true}}).routes.historyRevision,undefined);
 const history={sales:true,transfers:false};
 const parsed=parseProductionHostConfiguration({...base,routes:{...base.routes,historyRevision:history}});
 assert.deepEqual(parsed.routes.historyRevision,history);assert.ok(Object.isFrozen(parsed.routes.historyRevision));
 history.sales=false;assert.equal(parsed.routes.historyRevision?.sales,true);
 for(const value of [null,true,'true',{sales:'true'},{other:true}]) assert.throws(()=>parseProductionHostConfiguration({...base,routes:{...base.routes,historyRevision:value}}));
 assert.throws(()=>parseProductionHostConfiguration({...base,routes:{...base.routes,sales:false,historyRevision:{sales:true}}}));
 assert.throws(()=>parseProductionHostConfiguration({...base,routes:{...base.routes,transfers:false,historyRevision:{transfers:true}}}));
});


test('media presentation is independent and closed unless exact product maintenance is selected',()=>{
 const base=configuration(),routes={...base.routes,products:true,maintenance:{products:true}};
 assert.equal(parseProductionHostConfiguration({...base,routes}).routes.productMediaReady,undefined);
 assert.equal(parseProductionHostConfiguration({...base,routes:{...routes,productMediaReady:false}}).routes.productMediaReady,false);
 assert.equal(parseProductionHostConfiguration({...base,routes:{...routes,productMediaReady:true}}).routes.productMediaReady,true);
 for(const productMediaReady of [null,'true',1,{},[]])assert.throws(()=>parseProductionHostConfiguration({...base,routes:{...routes,productMediaReady}}));
 for(const incomplete of [{...base.routes,productMediaReady:true},{...base.routes,products:true,productMediaReady:true},{...routes,products:false,productMediaReady:true},{...routes,maintenance:{products:false},productMediaReady:true}])assert.throws(()=>parseProductionHostConfiguration({...base,routes:incomplete}));
});

test('inventory output capability is explicit and backwards compatible',()=>{
 const base=configuration();
 assert.equal(parseProductionHostConfiguration(base).routes.inventoryOutput,undefined);
 assert.equal(parseProductionHostConfiguration({...base,routes:{...base.routes,inventoryOutput:false}}).routes.inventoryOutput,false);
 assert.equal(parseProductionHostConfiguration({...base,routes:{...base.routes,inventoryOutput:true}}).routes.inventoryOutput,true);
 assert.throws(()=>parseProductionHostConfiguration({...base,routes:{...base.routes,inventoryOutput:'false'}}));
 assert.throws(()=>parseProductionHostConfiguration({...base,routes:{...base.routes,inventory:false,inventoryOutput:true}}));
});

test('Exact35 production requires ordinary documents and rejects legacy revisions', () => {
 const base=configuration();
 const check=(routes: object)=>parseExact35ProductionHostConfiguration({...base,routes:{...base.routes,...routes}});
 const ordinary={documentListProfile:'source-confirmed-ordinary-documents-v1'};
 assert.equal(check(ordinary).routes.documentListProfile,ordinary.documentListProfile);
 assert.doesNotThrow(()=>check({...ordinary,historyRevision:{sales:false,transfers:false}}));
 assert.throws(()=>check({}));
 assert.throws(()=>check({documentListProfile:'legacy'}));
 for(const kind of ['sales','transfers'])assert.throws(()=>check({...ordinary,historyRevision:{[kind]:true}}));
});

test('the new transfer responsible field activates only on manual transfer creation', () => {
  const base = configuration(), routes = {...base.routes, newTransferResponsibleReady: true};
  assert.throws(() => parseProductionHostConfiguration({...base, routes}));
  const active = parseProductionHostConfiguration({...base, routes: {...routes, transferManualCreate: true}});
  assert.equal(active.routes.newTransferResponsibleReady, true);
  assert.equal(active.routes.documentResponsibleReady, undefined);
});

test('one portable configuration resolves only to the current HTTPS page, with versioned assets',()=>{
 const a={...configuration(),http:{originMode:'same-origin',basePath:'/api'}};
 for(const page of ['https://localhost:18443','https://synthetic.test']){
  const parsed=parseProductionHostConfiguration(a,page);
  assert.equal(parsed.http.origin,page);
  assert.equal(parsed.http.basePath,'/api');
  assert.equal(releaseAssetReference(parsed,'application.js'),'/assets/replica-test/application.js');
  assert.equal(productionAssetUrl(parsed,'application.js'),page+'/assets/replica-test/application.js');
  assert.deepEqual(serializeHostConfiguration(parsed).http,{originMode:'same-origin',basePath:'/api'});
 }
 assert.throws(()=>parseProductionHostConfiguration(a));
 assert.throws(()=>parseProductionHostConfiguration(a,'http://localhost:18443'));
 assert.throws(()=>parseProductionHostConfiguration({...a,http:{...a.http,origin:'https://synthetic.test'}},'https://localhost:18443'));
 assert.throws(()=>parseProductionHostConfiguration({...a,assets:{basePath:'/assets/'}},'https://localhost:18443'));
});
