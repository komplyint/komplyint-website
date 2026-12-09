import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID, generateKeyPairSync, createSign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadGrants, eventError, hash, readFilters, registry } from '../contract.mjs'
import { openStore, dayKey } from '../store.mjs'
import { createInsightsServer } from '../server.mjs'
import { createSender } from '../sender.mjs'
const SHA='a'.repeat(40), now=Date.parse('2026-12-09T12:00:00Z'),token=randomBytes(32).toString('base64url')
const spec={id:'vat-stage',token_sha256:hash(token),product:'finance',release_id:SHA,environment:'staging',measurement_mode:'synthetic',valid_until:'2027-01-01T00:00:00Z',approval_ref:'synthetic fixture only',features:{vat_net:['view','start','complete','failure','export_complete']}}
const grants=loadGrants([spec],'staging')
const event=(overrides={})=>({schema_version:'1.1.0',event_id:randomUUID(),product:'finance',feature_id:'vat_net',action:'complete',release_id:SHA,environment:'staging',measurement_mode:'synthetic',...overrides})
const filters=readFilters(new URL('http://localhost/admin/analytics?product=finance&feature=vat_net'),'staging')
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048})
const env={KOMPLYINT_ACCESS_TEAM_DOMAIN:'team.cloudflareaccess.com',KOMPLYINT_ACCESS_AUD:'fixture-aud',KOMPLYINT_ADMIN_EMAILS:'owner@example.invalid'}
const fetchImpl=async()=>({ok:true,json:async()=>({keys:[{...publicKey.export({format:'jwk'}),kid:'k',alg:'RS256',use:'sig'}]})})
function jwt(email='owner@example.invalid'){
 const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url')
 const part=b64({alg:'RS256',kid:'k'})+'.'+b64({iss:'https://team.cloudflareaccess.com',aud:['fixture-aud'],iat:now/1000-1,exp:now/1000+60,email})
 const sign=createSign('RSA-SHA256');sign.update(part);return part+'.'+sign.sign(privateKey).toString('base64url')
}
test('registry has unique product/feature pairs and all four products',()=>{
 assert.equal(new Set(registry.features.map(f=>f.product+'/'+f.feature_id)).size,registry.features.length)
 assert.equal(new Set(registry.features.map(f=>f.product)).size,4)
 assert.equal(registry.features.length,66)
})
test('closed event contract, release/environment and feature grants',()=>{
 assert.equal(eventError(event(),grants[0],'staging'),null)
 for(const x of [{amount:'100'},{feature_id:'unknown'},{product:'scope'},{event_id:'bad'},{release_id:'b'.repeat(40)},{environment:'production'},{measurement_mode:'consented_product'},{action:'help_open'},{action:'failure'},{error_code:'invalid_input'},{language:'private customer'}])assert.notEqual(eventError(event(x),grants[0],'staging'),null,JSON.stringify(x))
 assert.equal(eventError(event({action:'failure',error_code:'invalid_input'}),grants[0],'staging'),null)
 assert.throws(()=>loadGrants([{...spec,environment:'production'}],'production',{productionEnabled:true}))
 assert.throws(()=>loadGrants([{...spec,features:{vat_net:['made_up']}}],'staging'))
 assert.throws(()=>loadGrants([{...spec,environment:'production',measurement_mode:'approved_server_aggregate'}],'production'))
 assert.throws(()=>loadGrants([{...spec,environment:'production',measurement_mode:'approved_server_aggregate'}],'production',{productionEnabled:true}))
})
test('persisted atomic dedupe, conflicts, quota, environment separation and retention',()=>{
 const dir=mkdtempSync(join(tmpdir(),'komp-insights-')),path=join(dir,'db.sqlite')
 try{
  let s=openStore(path,'staging',{dailyLimit:3})
  const e=event()
  assert.equal(s.record(e,now),'accepted')
  assert.equal(s.record(e,now),'duplicate')
  assert.equal(s.record({...e,action:'view'},now),'conflict')
  assert.equal(s.record(event({action:'start'}),now),'accepted')
  assert.equal(s.record(event({action:'failure',error_code:'invalid_input'}),now),'accepted')
  assert.equal(s.record(event(),now),'quota')
  s.close()
  assert.throws(()=>openStore(path,'production'))
  s=openStore(path,'staging')
  const data=s.summary(filters,grants,now),row=data.rows[0]
  assert.equal(row.metrics.complete,1);assert.equal(row.metrics.start,1);assert.equal(row.metrics.view,null);assert.equal(row.metrics.failure,1);assert.equal(row.completion_proxy,1);assert.equal(row.error_rate,0.5);assert.equal(row.coverage,3)
  assert.equal(data.segments.error[0].value,'invalid_input')
  assert.equal(s.record(e,now),'duplicate')
  const p=s.prune(now+31*86400000);assert.equal(p.ids,3);assert.equal(p.rollups,0)
  const old=s.prune(now+400*86400000);assert.equal(old.rollups,3)
  assert.equal(s.summary(filters,[],now+400*86400000).rows[0].metrics.complete,null)
  s.close()
 }finally{rmSync(dir,{recursive:true,force:true})}
})
test('Helsinki day boundary is not UTC midnight',()=>assert.equal(dayKey(Date.parse('2026-12-09T22:30:00Z')),'2026-12-10'))
test('real HTTP sender to persistent collector and signed private admin',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'komp-http-')),path=join(dir,'stage.sqlite')
 const store=openStore(path,'staging')
 const server=createInsightsServer({store,grants,environment:'staging',adminOptions:{env,fetchImpl},clock:()=>now,maxPerMinute:20})
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
 const origin='http://127.0.0.1:'+server.address().port
 const post=(e,secret=token)=>fetch(origin+'/_ingest/v1/events',{method:'POST',headers:{'content-type':'application/json',Authorization:'Bearer '+secret},body:JSON.stringify(e)})
 const admin=(path='/admin/analytics/data?product=finance&feature=vat_net',j=jwt())=>fetch(origin+path,{headers:{'cf-access-jwt-assertion':j}})
 try{
  assert.equal((await fetch(origin+'/admin')).status,404)
  assert.equal((await fetch(origin+'/admin/analytics/data',{headers:{'cf-access-authenticated-user-email':'owner@example.invalid'}})).status,404)
  assert.equal((await admin(undefined,jwt('outsider@example.invalid'))).status,404)
  assert.equal((await post(event(),randomBytes(32).toString('base64url'))).status,401)
  assert.equal((await post(event({company:'Private business'}))).status,422)
  assert.equal((await post(event({feature_id:'opportunity_local'}))).status,422)
  assert.equal((await post(event({note:'x'.repeat(3000)}))).status,413)
  const e=event();assert.equal((await post(e)).status,201);assert.equal((await post(e)).status,200)
  assert.equal((await post({...e,action:'start'})).status,409)
  const emit=createSender({origin,token,product:'finance',release_id:SHA,environment:'staging',measurement_mode:'synthetic'})
  for(const action of ['view','start','failure','export_complete'])assert.equal((await emit({feature_id:'vat_net',action,...(action==='failure'?{error_code:'invalid_input'}:{})})).sent,true)
  const response=await admin();assert.equal(response.status,200);assert.match(response.headers.get('cache-control'),/no-store/)
  const data=await response.json();assert.equal(data.rows[0].metrics.complete,1);assert.equal(data.rows[0].metrics.start,1);assert.equal(data.rows[0].metrics.failure,1);assert.equal(data.rows[0].metrics.export_complete,1);assert.equal(data.rows[0].coverage,4)
  const html=await admin('/admin/analytics?product=finance&feature=vat_net&theme=light');assert.equal(html.status,200)
  const body=await html.text();assert.match(body,/STAGING — synthetic qualification/);assert.match(body,/Feature usage matrix/);assert.match(body,/class="light"/);assert.match(body,/VAT from net price/)
  assert.equal((await admin('/admin/analytics/data?product=finance&mode=approved_server_aggregate')).status,400)
  const empty=await admin('/admin/analytics/data?product=scope');const emptyData=await empty.json();assert.ok(emptyData.rows.every(r=>r.metrics.complete===null))
  const consentOff=createSender({origin,token,product:'finance',release_id:SHA,environment:'production',measurement_mode:'consented_product',fetchImpl:()=>{throw Error('network must not run')}})
  assert.deepEqual(await consentOff({feature_id:'vat_net',action:'complete'}),{sent:false,reason:'consent_off'})
  const unavailable=createSender({origin,token,product:'finance',release_id:SHA,environment:'staging',measurement_mode:'synthetic',fetchImpl:async()=>{throw Error('unavailable')}})
  assert.deepEqual(await unavailable({feature_id:'vat_net',action:'complete'}),{sent:false,reason:'collector_unavailable'})
 }finally{await new Promise(resolve=>server.close(resolve));store.close();rmSync(dir,{recursive:true,force:true})}
})
