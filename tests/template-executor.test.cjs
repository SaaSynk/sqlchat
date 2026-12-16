'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTemplateExecutor, reportingRequestDigest } = require('../src/fru-query/template-executor.cjs');
const catalog = [{id:'scores',datasetId:'pulse',sql:'SELECT $1',params:['string'],disclosure:{classification:'synthetic',columns:['score']}}];
test('binds server-owned tenant, SQL, dataset and immutable parameters to authorization', async () => {
  const params = ['original']; let requested; let executed;
  const run = createTemplateExecutor({catalog, resolveTenant: async () => { params[0]='changed'; return 'tenant-a'; }, authorize: async (req, action) => { requested=req; return {kind:'executed',result:await action({...req,taskRef:null},new AbortController().signal)}; }, execute: async (q) => { executed=q; return [{score:1,test_data:true}]; }});
  assert.deepEqual(await run({token:'signed',templateId:'scores',params}),{kind:'executed',result:[{score:1}]});
  assert.equal(requested.tenantId,'tenant-a');
  const enrolled = reportingRequestDigest('tenant-a', catalog[0], ['original']);
  assert.match(enrolled,/^[a-f0-9]{64}$/);
  assert.equal(requested.requestDigest, enrolled);
  const changedProjection = {...catalog[0], disclosure:{classification:'synthetic',columns:['confidence']}};
  assert.notEqual(reportingRequestDigest('tenant-a', changedProjection, ['original']), enrolled);
  assert.deepEqual(executed,{tenantId:'tenant-a',datasetId:'pulse',sql:'SELECT $1',params:['original']});
});
test('rejects invalid input, authorization errors, and altered bindings before execution', async () => {
  let calls=0;
  const run = createTemplateExecutor({catalog,resolveTenant:async()=> 'a',authorize:async(req,action)=>action({...req,tenantId:'b'},new AbortController().signal),execute:async()=>{calls++;}});
  const getter = []; Object.defineProperty(getter, '0', {get(){throw Error('must not read');}}); getter.length=1;
  for (const input of [{token:'x',templateId:'unknown',params:[]},{token:'x',templateId:'scores',params:[1]},{token:'x',templateId:'scores',params:new Array(1)},{token:'x',templateId:'scores',params:getter},{token:'x',templateId:'scores',params:['x']}]) assert.deepEqual(await run(input),{kind:'denied'});
  assert.equal(calls,0);
});
