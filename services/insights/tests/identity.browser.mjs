import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { createInsightsServer } from '../server.mjs'
import { openStore } from '../store.mjs'
import { ADMIN_ORIGIN, ISSUER } from '../oidc-admin.mjs'
// Browser rendering and actual form navigation only, no real provider traffic.
// The relay emulates Caddy's canonical host and TLS origin for this loopback fixture.
const env={KOMP_INSIGHTS_AUTH_MODE:'oidc',KOMP_INSIGHTS_OIDC_CLIENT_ID:'browser-fixture-client',KOMP_INSIGHTS_OWNER_SUBJECT:'fixture-owner',KOMP_INSIGHTS_OWNER_EMAIL:'owner@example.invalid'}
const metadata={issuer:ISSUER,authorization_endpoint:ISSUER+'/oauth/v2/authorize',token_endpoint:ISSUER+'/oauth/v2/token',jwks_uri:ISSUER+'/oauth/v2/keys',userinfo_endpoint:ISSUER+'/oidc/v1/userinfo',response_types_supported:['code'],grant_types_supported:['authorization_code'],subject_types_supported:['public'],id_token_signing_alg_values_supported:['RS256'],token_endpoint_auth_methods_supported:['none'],code_challenge_methods_supported:['S256']}
const store=openStore(':memory:','staging')
const app=createInsightsServer({store,grants:[],environment:'staging',adminOptions:{env,oidcFetchImpl:async(input)=>{
  assert.equal(new URL(input instanceof Request?input.url:input).href,ISSUER+'/.well-known/openid-configuration');return Response.json(metadata)
},audit:()=>{}}})
await new Promise(r=>app.listen(0,'127.0.0.1',r))
let localOrigin
const relay=http.createServer((req,res)=>{
  const headers={...req.headers,host:'admin.komplyint.fi'}
  if(headers.origin===localOrigin)headers.origin=ADMIN_ORIGIN
  const forward=http.request({hostname:'127.0.0.1',port:app.address().port,path:req.url,method:req.method,headers},up=>{res.writeHead(up.statusCode,up.headers);up.pipe(res)})
  forward.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end()});req.pipe(forward)
})
await new Promise(r=>relay.listen(0,'127.0.0.1',r));localOrigin='http://127.0.0.1:'+relay.address().port
let browser
try{
  mkdirSync('insights-visual',{recursive:true})
  browser=await chromium.launch()
  for(const [name,width,height] of [['desktop',1440,1000],['mobile',320,760]]){
    const page=await browser.newPage({viewport:{width,height},reducedMotion:'reduce'})
    let authRequest
    await page.route('https://auth.komplyint.fi/**',async route=>{
      const u=new URL(route.request().url());assert.equal(u.pathname,'/oauth/v2/authorize');authRequest=u
      await route.fulfill({status:200,contentType:'text/plain',body:'Synthetic provider endpoint — no actual sign-in'})
    })
    assert.equal((await page.goto(localOrigin+'/admin/analytics')).status(),200)
    assert.ok(page.url().endsWith('/auth/sign-in'))
    assert.ok(await page.getByRole('heading',{name:'Sign in to Insights.'}).isVisible())
    const image=page.getByRole('img',{name:'Komplyint',exact:true});assert.ok(await image.isVisible())
    assert.ok(await image.evaluate(e=>e.complete&&e.naturalWidth>0&&e.naturalHeight>0&&getComputedStyle(e).filter==='none'))
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    assert.doesNotMatch(await page.locator('body').innerText(),/ZITADEL|Cloudflare/)
    assert.equal(await page.locator('form').getAttribute('action'),'/auth/login')
    await page.screenshot({path:'insights-visual/identity-'+name+'.png',fullPage:true})
    const messages=[]
    page.on('console',m=>{if(m.type()==='error')messages.push(m.text())})
    const responsePromise=page.waitForResponse(r=>r.url()===localOrigin+'/auth/login'&&r.request().method()==='POST',{timeout:10000})
    await page.getByRole('button',{name:'Continue securely'}).click({noWaitAfter:true})
    const response=await responsePromise
    assert.equal(response.status(),303,'real form POST must redirect; browser errors: '+messages.join(' | '))
    assert.equal(new URL(response.headers()['location']).origin,ISSUER)
    await page.waitForURL(u=>u.origin===ISSUER&&u.pathname==='/oauth/v2/authorize',{timeout:10000})
    assert.ok(authRequest);assert.equal(authRequest.searchParams.get('client_id'),env.KOMP_INSIGHTS_OIDC_CLIENT_ID)
    assert.equal(authRequest.searchParams.get('redirect_uri'),ADMIN_ORIGIN+'/auth/callback')
    assert.equal(authRequest.searchParams.get('code_challenge_method'),'S256')
    await page.close()
  }
  console.log('PASS: exact official brand on 1440/320px sign-in, no overflow/vendor text; real form initiates OIDC PKCE to fixture provider')
}finally{
  if(browser)await browser.close()
  await new Promise(r=>relay.close(r));await new Promise(r=>app.close(r));store.close()
}
