import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { generateKeyPairSync, createSign, createHash } from 'node:crypto'
import { createAccountServer, readAccountConfig } from '../account-server.mjs'
import { createInsightsServer } from '../server.mjs'
import { openStore } from '../store.mjs'
import { ACCOUNT_ORIGIN, ADMIN_ORIGIN, ISSUER, ORG_CLAIM } from '../identity-session.mjs'
const env={KOMP_ACCOUNT_ENABLED:'1',KOMP_ACCOUNT_OIDC_CLIENT_ID:'fixture-account-client',KOMP_ACCOUNT_ORG_ID:'1111',KOMP_ACCOUNT_ADMIN_CLIENT_ID:'fixture-admin-client',KOMP_ACCOUNT_ADMIN_ORG_ID:'2222',KOMP_ACCOUNT_REGISTRATION_ENABLED:'1',KOMP_ACCOUNT_GOOGLE_ENABLED:'1',KOMP_ACCOUNT_GOOGLE_IDP_ID:'3333'}
const metadata={issuer:ISSUER,authorization_endpoint:ISSUER+'/oauth/v2/authorize',token_endpoint:ISSUER+'/oauth/v2/token',jwks_uri:ISSUER+'/oauth/v2/keys',userinfo_endpoint:ISSUER+'/oidc/v1/userinfo',response_types_supported:['code'],grant_types_supported:['authorization_code'],subject_types_supported:['public'],id_token_signing_alg_values_supported:['RS256'],token_endpoint_auth_methods_supported:['none'],code_challenge_methods_supported:['S256']}
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048})
const other=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey
const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url')
const signed=(claims,key=privateKey)=>{const p=b64({alg:'RS256',kid:'k',typ:'JWT'})+'.'+b64(claims);return p+'.'+createSign('RSA-SHA256').update(p).sign(key).toString('base64url')}
const cookie=(r,name)=>r.headers.getSetCookie().find(s=>s.startsWith(name+'=')).split(';')[0]
const FLOW='__Host-komplyint_account_flow',SESSION='__Host-komplyint_account_session'
function request(s,path,opts={}){
  return new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:s.address().port,path,method:opts.method||'GET',headers:{Host:'account.komplyint.fi',...opts.headers}},r=>{
      const chunks=[];r.on('data',x=>chunks.push(x));r.on('error',reject);r.on('end',()=>{const h=new Headers();for(let i=0;i<r.rawHeaders.length;i+=2)h.append(r.rawHeaders[i],r.rawHeaders[i+1]);resolve(new Response(Buffer.concat(chunks),{status:r.statusCode,headers:h}))})
    });req.on('error',reject);req.end()
  })
}
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',r))
const close=s=>new Promise(r=>s.close(r))
test('customer configuration requires an isolated client and organization; no admin client reuse',()=>{
  assert.equal(readAccountConfig({}),null)
  assert.equal(readAccountConfig({...env,KOMP_ACCOUNT_ORG_ID:'2222'}),null)
  assert.equal(readAccountConfig({...env,KOMP_ACCOUNT_OIDC_CLIENT_ID:'fixture-admin-client'}),null)
  assert.equal(readAccountConfig({...env,KOMP_ACCOUNT_OIDC_CLIENT_ID:'403475991286054915'}),null)
  assert.equal(readAccountConfig({...env,KOMP_ACCOUNT_ADMIN_ORG_ID:''}),null)
  assert.equal(readAccountConfig({...env,KOMP_ACCOUNT_REGISTRATION_ENABLED:'0'}).registration,false)
  assert.ok(readAccountConfig(env))
})
test('actual signed customer sign-in and signup, Google routing, isolated organization and sessions',async()=>{
  let pending,mode='valid',now=Date.now(),exchanges=0
  const provider=async(input,init)=>{
    const u=new URL(input instanceof Request?input.url:input)
    if(u.href===ISSUER+'/.well-known/openid-configuration')return Response.json(metadata)
    if(u.href===metadata.jwks_uri)return Response.json({keys:[{...publicKey.export({format:'jwk'}),kid:'k',alg:'RS256',use:'sig'}]})
    if(u.href===metadata.token_endpoint){
      exchanges++
      const body=new URLSearchParams(init.body)
      assert.equal(body.get('client_id'),env.KOMP_ACCOUNT_OIDC_CLIENT_ID)
      assert.equal(body.get('redirect_uri'),ACCOUNT_ORIGIN+'/auth/callback')
      assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'),pending.searchParams.get('code_challenge'))
      const t=Math.floor(Date.now()/1000)
      const claims={iss:ISSUER,sub:'fixture-customer',aud:mode==='admin-audience'?env.KOMP_ACCOUNT_ADMIN_CLIENT_ID:env.KOMP_ACCOUNT_OIDC_CLIENT_ID,azp:env.KOMP_ACCOUNT_OIDC_CLIENT_ID,iat:t,exp:t+600,auth_time:t-2,nonce:mode==='wrong-nonce'?'bad':pending.searchParams.get('nonce'),amr:['pwd'],[ORG_CLAIM]:mode==='wrong-org'?'2222':'1111'}
      return Response.json({access_token:'fixture-access',token_type:'Bearer',expires_in:600,id_token:signed(claims,mode==='forged'?other:privateKey)})
    }
    if(u.href===metadata.userinfo_endpoint)return Response.json({sub:mode==='wrong-sub'?'other':'fixture-customer',email:'customer@example.invalid',email_verified:mode!=='unverified',[ORG_CLAIM]:mode==='wrong-info-org'?'2222':'1111'})
    throw Error('unexpected network')
  }
  const s=createAccountServer({env,clock:()=>now,fetchImpl:provider,audit:()=>{}})
  const store=openStore(':memory:','staging')
  const admin=createInsightsServer({store,grants:[],environment:'staging',adminOptions:{env:{KOMP_INSIGHTS_AUTH_MODE:'oidc',KOMP_INSIGHTS_OIDC_CLIENT_ID:env.KOMP_ACCOUNT_ADMIN_CLIENT_ID,KOMP_INSIGHTS_OWNER_SUBJECT:'fixture-customer',KOMP_INSIGHTS_OWNER_EMAIL:'customer@example.invalid'},oidcFetchImpl:provider,audit:()=>{}}})
  await listen(s);await listen(admin)
  const get=(p,c='')=>request(s,p,{headers:c?{Cookie:c}:{}})
  const post=(p,c='',origin=ACCOUNT_ORIGIN)=>request(s,p,{method:'POST',headers:{Origin:origin,...(c?{Cookie:c}:{})}})
  const start=async(signup=false,google=false)=>{
    const r=await post('/auth/'+(signup?'signup':'login')+(google?'?provider=google':''))
    assert.equal(r.status,303);pending=new URL(r.headers.get('location'))
    assert.equal(pending.origin,ISSUER);assert.equal(pending.searchParams.get('prompt'),signup?'create':'login')
    assert.equal(pending.searchParams.get('redirect_uri'),ACCOUNT_ORIGIN+'/auth/callback')
    assert.equal(pending.searchParams.get('code_challenge_method'),'S256')
    const scopes=pending.searchParams.get('scope').split(' ')
    assert.ok(scopes.includes('urn:zitadel:iam:org:id:1111'));assert.equal(scopes.includes('urn:zitadel:iam:org:idp:id:3333'),google)
    return cookie(r,FLOW)
  }
  const cb=(state=pending.searchParams.get('state'))=>'/auth/callback?code=fixture-code&state='+encodeURIComponent(state)
  try{
    assert.equal((await get('/account')).status,303)
    assert.equal((await get('/admin/analytics')).status,404)
    assert.equal((await post('/_ingest/v1/events')).status,404)
    assert.equal((await request(s,'/auth/sign-in',{headers:{Host:'admin.komplyint.fi'}})).status,404)
    const signin=await (await get('/auth/sign-in')).text();assert.match(signin,/href="\/auth\/sign-in" aria-current="page"/);assert.match(signin,/action="\/auth\/login"/)
    const signup=await (await get('/auth/sign-up')).text();assert.match(signup,/href="\/auth\/sign-up" aria-current="page"/);assert.match(signup,/action="\/auth\/signup\?provider=google"/)
    assert.equal((await post('/auth/signup','','https://evil.invalid')).status,403)
    assert.equal((await post('/auth/signup?provider=anything')).status,404)
    let flow=await start(true,true)
    assert.equal((await get(cb(),'' )).status,403)
    assert.equal((await get(cb('wrong'),flow)).status,403);assert.equal(exchanges,0)
    const ok=await get(cb(),flow);assert.equal(ok.status,303);assert.equal(ok.headers.get('location'),'/account')
    const session=cookie(ok,SESSION);assert.match(ok.headers.getSetCookie().join(' '),/Secure; HttpOnly; SameSite=Lax/)
    assert.equal((await get(cb(),flow)).status,403)
    const profile=await get('/account',session);assert.equal(profile.status,200);assert.match(await profile.text(),/customer@example.invalid/)
    assert.equal((await request(admin,'/admin/analytics/data',{headers:{Host:'admin.komplyint.fi',Cookie:session}})).status,404)
    assert.equal((await post('/auth/logout',session,'https://evil.invalid')).status,403)
    assert.equal((await post('/auth/logout',session)).status,303)
    assert.equal((await get('/account',session)).status,303)
    for(const bad of ['admin-audience','wrong-org','wrong-info-org','wrong-sub','wrong-nonce','forged','unverified']){
      mode=bad;flow=await start();assert.equal((await get(cb(),flow)).status,403,bad)
    }
    mode='valid';flow=await start();const next=cookie(await get(cb(),flow),SESSION)
    now+=301000;assert.equal((await get('/account',next)).status,303)
  }finally{await close(s);await close(admin);store.close()}
})
test('registration and Google disabled by default; disabled account service denies all account routes',async()=>{
  for(const settings of [{...env,KOMP_ACCOUNT_REGISTRATION_ENABLED:'0',KOMP_ACCOUNT_GOOGLE_ENABLED:'0'},{}]){
    const s=createAccountServer({env:settings,fetchImpl:()=>{throw Error('must not fetch')},audit:()=>{}});await listen(s)
    try{
      const r=await request(s,'/auth/sign-in')
      if(settings.KOMP_ACCOUNT_ENABLED){assert.equal(r.status,200);assert.doesNotMatch(await r.text(),/Sign up|Continue with Google/)}else assert.equal(r.status,404)
      assert.equal((await request(s,'/auth/sign-up')).status,404)
      assert.equal((await request(s,'/auth/signup',{method:'POST',headers:{Origin:ACCOUNT_ORIGIN}})).status,404)
      assert.equal((await request(s,'/auth/login?provider=google',{method:'POST',headers:{Origin:ACCOUNT_ORIGIN}})).status,404)
    }finally{await close(s)}
  }
})
