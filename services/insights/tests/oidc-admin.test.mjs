import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, createSign, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { createInsightsServer } from '../server.mjs'
import { openStore } from '../store.mjs'
import { ADMIN_ORIGIN, ISSUER, readOidcConfig } from '../oidc-admin.mjs'

const env={KOMP_INSIGHTS_AUTH_MODE:'oidc',KOMP_INSIGHTS_OIDC_CLIENT_ID:'fixture-client',KOMP_INSIGHTS_OWNER_SUBJECT:'fixture-owner',KOMP_INSIGHTS_OWNER_EMAIL:'owner@example.invalid'}
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048})
const other=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey
const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url')
const hash=x=>createHash('sha256').update(x).digest('hex')
const metadata={issuer:ISSUER,authorization_endpoint:ISSUER+'/oauth/v2/authorize',token_endpoint:ISSUER+'/oauth/v2/token',jwks_uri:ISSUER+'/oauth/v2/keys',userinfo_endpoint:ISSUER+'/oidc/v1/userinfo',response_types_supported:['code'],grant_types_supported:['authorization_code'],subject_types_supported:['public'],id_token_signing_alg_values_supported:['RS256'],token_endpoint_auth_methods_supported:['none'],code_challenge_methods_supported:['S256']}
const cookie=(r,name)=>r.headers.getSetCookie().find(s=>s.startsWith(name+'=')).split(';')[0]
const FLOW='__Host-komplyint_admin_flow',SESSION='__Host-komplyint_admin_session'
const signed=(claims,key=privateKey)=>{
  const p=b64({alg:'RS256',kid:'k',typ:'JWT'})+'.'+b64(claims)
  return p+'.'+createSign('RSA-SHA256').update(p).sign(key).toString('base64url')
}
test('exact original owner SVG and deny incomplete OIDC settings',()=>{
  const svg=readFileSync(new URL('../komplyint-logo.svg',import.meta.url))
  assert.equal(hash(svg),'6cd1ec1c575c050a90717f031599581b953dcda712da0b90bf97d0f9db70794c')
  assert.equal(hash(readFileSync(new URL('../../../komplyint_logo_vectorized.svg',import.meta.url))),hash(svg))
  assert.equal(readOidcConfig({}),null)
  assert.equal(readOidcConfig({...env,KOMP_INSIGHTS_OWNER_SUBJECT:''}),null)
  assert.equal(readOidcConfig({...env,KOMP_INSIGHTS_OWNER_EMAIL:'*'}),null)
  assert.ok(readOidcConfig(env))
  assert.equal(readOidcConfig(env).googleIdp,'')
  assert.equal(readOidcConfig({...env,KOMP_INSIGHTS_GOOGLE_IDP_ID:'123456789'}).googleIdp,'')
  assert.equal(readOidcConfig({...env,KOMP_INSIGHTS_GOOGLE_ENABLED:'1',KOMP_INSIGHTS_GOOGLE_IDP_ID:'https://evil.invalid'}).googleIdp,'')
  assert.equal(readOidcConfig({...env,KOMP_INSIGHTS_OIDC_ORG_DOMAIN:'evil.invalid/path'}),null)
  assert.equal(hash(readFileSync(new URL('../google-continue.png',import.meta.url))),'5fbc34ec74f1c13ce098fcb2f1702e039609564d65082ca79aaea4447e3af35e')
})
test('actual OIDC client, signature, browser-bound PKCE, MFA, owner session, denial and logout over HTTP',async()=>{
  let now=Date.now(), pending, mode='valid', exchanges=0
  const audit=[]
  const provider=async(input,init)=>{
    const u=new URL(input instanceof Request?input.url:input)
    if(u.href===ISSUER+'/.well-known/openid-configuration')return Response.json(metadata)
    if(u.href===metadata.jwks_uri)return Response.json({keys:[{...publicKey.export({format:'jwk'}),kid:'k',alg:'RS256',use:'sig'}]})
    if(u.href===metadata.token_endpoint){
      exchanges++
      const body=new URLSearchParams(init.body)
      assert.equal(body.get('client_id'),env.KOMP_INSIGHTS_OIDC_CLIENT_ID)
      assert.equal(body.get('redirect_uri'),ADMIN_ORIGIN+'/auth/callback')
      assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'),pending.searchParams.get('code_challenge'))
      const t=Math.floor(Date.now()/1000)
      const claims={iss:ISSUER,sub:mode==='outsider'?'other-user':env.KOMP_INSIGHTS_OWNER_SUBJECT,aud:mode==='wrong-aud'?'other-client':env.KOMP_INSIGHTS_OIDC_CLIENT_ID,azp:mode==='wrong-azp'?'other-client':env.KOMP_INSIGHTS_OIDC_CLIENT_ID,iat:t,exp:t+600,auth_time:t-2,nonce:mode==='wrong-nonce'?'other':pending.searchParams.get('nonce'),amr:mode==='no-mfa'?['pwd']:['pwd','mfa']}
      return Response.json({access_token:'fixture-access',token_type:'Bearer',expires_in:600,id_token:signed(claims,mode==='forged'?other:privateKey)})
    }
    if(u.href===metadata.userinfo_endpoint)return Response.json({sub:mode==='wrong-sub'?'other-user':env.KOMP_INSIGHTS_OWNER_SUBJECT,email:env.KOMP_INSIGHTS_OWNER_EMAIL,email_verified:mode!=='unverified'})
    throw Error('unexpected outbound network')
  }
  const store=openStore(':memory:','staging')
  const server=createInsightsServer({store,grants:[],environment:'staging',clock:()=>now,adminOptions:{env:{...env,KOMP_INSIGHTS_GOOGLE_ENABLED:'1',KOMP_INSIGHTS_GOOGLE_IDP_ID:'123456789',KOMP_INSIGHTS_OIDC_ORG_DOMAIN:'fixture.example.invalid'},oidcFetchImpl:provider,audit:e=>audit.push(e)}})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const origin='http://127.0.0.1:'+server.address().port
  // Node's Fetch normalizes Host to the loopback URL. Use real node:http
  // requests with the production vhost, exactly as Caddy would forward them.
  // This is a fixture transport correction, not a relaxation of the app guard.
  const request=(path,opts={})=>new Promise((resolve,reject)=>{
    const req=http.request(origin+path,{method:opts.method||'GET',headers:{host:'admin.komplyint.fi',...opts.headers}},res=>{
      const chunks=[];res.on('data',x=>chunks.push(x));res.on('error',reject);res.on('end',()=>{
        const headers=new Headers()
        for(let i=0;i<res.rawHeaders.length;i+=2)headers.append(res.rawHeaders[i],res.rawHeaders[i+1])
        resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers}))
      })
    })
    req.on('error',reject);req.end(opts.body)
  })
  const post=(path,c='',o=ADMIN_ORIGIN)=>request(path,{method:'POST',headers:{Origin:o,...(c?{Cookie:c}:{})}})
  const get=(path,c='')=>request(path,{headers:c?{Cookie:c}:{}})
  const start=async(google=false)=>{
    const r=await post('/auth/login'+(google?'?provider=google':''))
    assert.equal(r.status,303)
    pending=new URL(r.headers.get('location'))
    assert.equal(pending.origin,ISSUER);assert.equal(pending.searchParams.get('redirect_uri'),ADMIN_ORIGIN+'/auth/callback')
    assert.equal(pending.searchParams.get('code_challenge_method'),'S256')
    const scopes=pending.searchParams.get('scope').split(' ')
    assert.ok(scopes.includes('urn:zitadel:iam:org:domain:primary:fixture.example.invalid'))
    assert.equal(scopes.includes('urn:zitadel:iam:org:idp:id:123456789'),google)
    assert.ok(pending.searchParams.get('nonce'));assert.ok(pending.searchParams.get('state'))
    assert.match(r.headers.getSetCookie().join(' '),/Secure; HttpOnly; SameSite=Lax/)
    return cookie(r,FLOW)
  }
  const cb=(state=pending.searchParams.get('state'))=>'/auth/callback?code=fixture-code&state='+encodeURIComponent(state)
  try{
    assert.equal((await request('/admin/analytics',{headers:{host:'wrong.invalid'}})).status,404)
    assert.equal((await get('/admin/analytics')).status,303)
    assert.equal((await get('/admin/analytics/data')).status,404)
    assert.equal((await request('/admin/analytics/data',{headers:{'cf-access-authenticated-user-email':env.KOMP_INSIGHTS_OWNER_EMAIL,'cf-access-jwt-assertion':'forged'}})).status,404)
    assert.equal((await post('/auth/login','','https://evil.invalid')).status,403)
    const page=await get('/auth/sign-in');assert.equal(page.status,200);assert.equal(page.headers.get('referrer-policy'),'same-origin');assert.match(page.headers.get('content-security-policy'),/form-action 'self' https:\/\/auth\.komplyint\.fi https:\/\/accounts\.google\.com;/);const body=await page.text()
    assert.match(body,/src="\/brand\/komplyint.svg"/);assert.match(body,/action="\/auth\/login"/);assert.doesNotMatch(body,/ZITADEL|Cloudflare/)
    const asset=await get('/brand/komplyint.svg');assert.equal(asset.status,200);assert.equal(hash(Buffer.from(await asset.arrayBuffer())),'6cd1ec1c575c050a90717f031599581b953dcda712da0b90bf97d0f9db70794c')
    assert.match(body,/aria-label="Continue with Google"/)
    assert.doesNotMatch(body,/href="\/auth\/sign-up"/)
    assert.equal((await get('/auth/sign-up')).status,404)
    assert.equal((await post('/auth/signup')).status,404)
    assert.equal((await post('/auth/login?provider=google&provider=other')).status,404)
    assert.equal((await post('/auth/login?provider=unknown')).status,404)
    assert.equal((await post('/auth/login?provider=google','','https://evil.invalid')).status,403)
    const googleAsset=await get('/brand/google-continue.png');assert.equal(googleAsset.status,200);assert.equal(hash(Buffer.from(await googleAsset.arrayBuffer())),'5fbc34ec74f1c13ce098fcb2f1702e039609564d65082ca79aaea4447e3af35e')
    let flow=await start()
    assert.equal((await get(cb(),'' )).status,403)
    assert.equal((await get(cb('wrong'),flow)).status,403)
    assert.equal((await get(cb('é'.repeat(pending.searchParams.get('state').length)),flow)).status,403);assert.equal(exchanges,0)
    const done=await get(cb(),flow);assert.equal(done.status,303);assert.equal(done.headers.get('location'),'/admin/analytics')
    const session=cookie(done,SESSION);assert.match(done.headers.getSetCookie().join(' '),/Secure; HttpOnly; SameSite=Lax/)
    assert.equal((await get(cb(),flow)).status,403,'callback replay')
    const admin=await get('/admin/analytics',session);assert.equal(admin.status,200);assert.equal(admin.headers.get('referrer-policy'),'same-origin');assert.match(admin.headers.get('content-security-policy'),/form-action 'self';/);assert.match(await admin.text(),/action="\/auth\/logout"/)
    assert.equal((await get('/admin/analytics/data',session)).status,200)
    assert.equal((await get('/admin/analytics/data',SESSION+'=invalid')).status,404)
    assert.equal((await post('/auth/logout',session,'https://evil.invalid')).status,403)
    assert.equal((await get('/admin/analytics/data',session)).status,200)
    assert.equal((await post('/auth/logout',session)).status,303)
    assert.equal((await get('/admin/analytics/data',session)).status,404)
    flow=await start(true)
    const googleDone=await get(cb(),flow);assert.equal(googleDone.status,303)
    const googleSession=cookie(googleDone,SESSION);assert.equal((await get('/admin/analytics/data',googleSession)).status,200)
    assert.equal((await post('/auth/logout',googleSession)).status,303)
    for(const failure of ['outsider','wrong-aud','wrong-azp','wrong-nonce','no-mfa','forged','wrong-sub','unverified']){
      mode=failure;flow=await start(true);const r=await get(cb(),flow)
      assert.equal(r.status,403,failure);assert.ok(!r.headers.getSetCookie().some(c=>c.startsWith(SESSION+'=')&&!c.includes('Max-Age=0')),failure)
    }
    mode='valid';flow=await start();now+=301000
    assert.equal((await get(cb(),flow)).status,403,'expired flow')
    now=Date.now();flow=await start();const next=cookie(await get(cb(),flow),SESSION)
    now+=301000;assert.equal((await get('/admin/analytics/data',next)).status,404,'idle expiry')
    assert.ok(audit.includes('login_allowed'));assert.ok(audit.includes('login_denied'));assert.ok(audit.includes('local_logout'))
    assert.ok(audit.every(e=>typeof e==='string'&&!e.includes('@')))
    assert.equal((await request('/_ingest/v1/events',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,401)
  }finally{await new Promise(resolve=>server.close(resolve));store.close()}
})
test('missing config and unknown mode fail closed; no fallback to forwarded identity',async()=>{
  for(const mode of ['oidc','invalid']){
    const store=openStore(':memory:','staging')
    const server=createInsightsServer({store,grants:[],environment:'staging',adminOptions:{env:{KOMP_INSIGHTS_AUTH_MODE:mode}}})
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    try{
      const origin='http://127.0.0.1:'+server.address().port
      for(const path of ['/admin','/admin/analytics/data','/auth/sign-in'])assert.equal((await fetch(origin+path,{redirect:'manual',headers:{host:'admin.komplyint.fi','cf-access-authenticated-user-email':'owner@example.invalid'}})).status,404)
    }finally{await new Promise(resolve=>server.close(resolve));store.close()}
  }
})

test('unconfigured Google remains absent and direct request fails closed',async()=>{
  const store=openStore(':memory:','staging')
  const s=createInsightsServer({store,grants:[],environment:'staging',adminOptions:{env,oidcFetchImpl:()=>{throw Error('must not fetch')},audit:()=>{}}})
  await new Promise(r=>s.listen(0,'127.0.0.1',r))
  const request=(path,method='GET')=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port:s.address().port,path,method,headers:{Host:'admin.komplyint.fi',Origin:ADMIN_ORIGIN}},r=>{
      const chunks=[];r.on('data',x=>chunks.push(x));r.on('end',()=>resolve({status:r.statusCode,body:Buffer.concat(chunks).toString(),headers:r.headers}))
    });req.on('error',reject);req.end()
  })
  try{
    const page=await request('/auth/sign-in')
    assert.equal(page.status,200);assert.doesNotMatch(page.body,/Continue with Google|provider=google/);assert.doesNotMatch(page.headers['content-security-policy'],/accounts\.google\.com/)
    assert.equal((await request('/auth/login?provider=google','POST')).status,404)
  }finally{await new Promise(r=>s.close(r));store.close()}
})
