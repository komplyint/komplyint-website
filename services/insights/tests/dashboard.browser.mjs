import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, randomUUID, createSign } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { openStore } from '../store.mjs'
import { loadGrants, hash } from '../contract.mjs'
import { createInsightsServer } from '../server.mjs'
// Ephemeral synthetic QA only; no fixture identities, credentials or seed data in runtime image.
const now=Date.now(),sha='a'.repeat(40),token=randomBytes(32).toString('base64url')
const grants=loadGrants([{id:'browser-fixture',token_sha256:hash(token),product:'finance',release_id:sha,environment:'staging',measurement_mode:'synthetic',valid_until:new Date(now+3600000).toISOString(),approval_ref:'browser fixture only',features:{vat_net:['view','start','complete','failure','export_complete']}}],'staging')
const store=openStore(':memory:','staging')
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048})
const env={KOMPLYINT_ACCESS_TEAM_DOMAIN:'team.cloudflareaccess.com',KOMPLYINT_ACCESS_AUD:'browser-fixture-only',KOMPLYINT_ADMIN_EMAILS:'owner@example.invalid'}
const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url')
const claims={iss:'https://team.cloudflareaccess.com',aud:[env.KOMPLYINT_ACCESS_AUD],iat:Math.floor(now/1000)-1,exp:Math.floor(now/1000)+3600,email:'owner@example.invalid'}
const part=b64({alg:'RS256',kid:'fixture'})+'.'+b64(claims)
const sign=createSign('RSA-SHA256');sign.update(part)
const jwt=part+'.'+sign.sign(privateKey).toString('base64url')
const fetchImpl=async()=>({ok:true,json:async()=>({keys:[{...publicKey.export({format:'jwk'}),kid:'fixture',alg:'RS256',use:'sig'}]})})
const server=createInsightsServer({store,grants,environment:'staging',adminOptions:{env,fetchImpl},clock:()=>now})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
const origin='http://127.0.0.1:'+server.address().port
let browser
try{
  for(const [action,n] of [['view',8],['start',5],['complete',4],['failure',1],['export_complete',2]]){
    for(let i=0;i<n;i++){
      const event={schema_version:'1.1.0',event_id:randomUUID(),product:'finance',feature_id:'vat_net',action,release_id:sha,environment:'staging',measurement_mode:'synthetic',language:'fi',source_channel:'internal',...(action==='failure'?{error_code:'invalid_input'}:{})}
      const r=await fetch(origin+'/_ingest/v1/events',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(event)})
      assert.equal(r.status,201)
    }
  }
  mkdirSync('insights-visual',{recursive:true})
  browser=await chromium.launch()
  const page=await browser.newPage({viewport:{width:1440,height:1000},extraHTTPHeaders:{'cf-access-jwt-assertion':jwt}})
  const response=await page.goto(origin+'/admin/analytics')
  assert.equal(response.status(),200)
  assert.equal(await page.locator('.card').count(),4)
  assert.match(await page.locator('.hint').innerText(),/STAGING/)
  assert.equal(await page.locator('.matrix tbody tr').count(),66)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const assertLogo=async p=>{const img=p.locator('.brand-mark img');await img.waitFor({state:'visible'});assert.ok(await img.evaluate(e=>e.complete&&e.naturalWidth>0&&e.naturalHeight>0&&getComputedStyle(e).filter==='none'),'official logo must render without recoloring')}
  await assertLogo(page)
  await page.screenshot({path:'insights-visual/desktop-dark.png'})
  await page.getByRole('link',{name:'VAT from net price',exact:true}).click()
  assert.ok(await page.getByRole('heading',{name:'Feature detail · VAT from net price'}).isVisible())
  assert.match(await page.locator('section.section.panel').last().innerText(),/complete: 4/)
  assert.equal(await page.locator('.matrix tbody tr').count(),1)
  await page.screenshot({path:'insights-visual/feature-detail.png',fullPage:true})
  await page.getByLabel('Theme',{exact:true}).selectOption('light')
  await page.getByRole('button',{name:'Apply filters'}).click()
  assert.equal(await page.locator('html').getAttribute('class'),'light')
  assert.equal(await page.locator('.matrix tbody tr').count(),15)
  await assertLogo(page)
  await page.screenshot({path:'insights-visual/desktop-light.png'})
  const mobile=await browser.newPage({viewport:{width:390,height:844},extraHTTPHeaders:{'cf-access-jwt-assertion':jwt}})
  await mobile.goto(origin+'/admin/analytics?product=finance&feature=vat_net')
  assert.ok(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'whole mobile page must not overflow')
  assert.ok(await mobile.getByRole('heading',{name:'Feature usage matrix'}).isVisible())
  assert.ok(await mobile.locator('.scroll').evaluate(e=>e.scrollWidth>e.clientWidth),'wide matrix scrolls inside its own region')
  await assertLogo(mobile)
  await mobile.screenshot({path:'insights-visual/mobile-dark.png',fullPage:true})
  const noAuth=await browser.newPage()
  assert.equal((await noAuth.goto(origin+'/admin/analytics')).status(),404)
  console.log('PASS: signed synthetic desktop/mobile journey, 66 rows, real fixture counts, feature drilldown, light/dark filters, contained mobile table, anonymous denied')
}finally{
  if(browser)await browser.close()
  await new Promise(resolve=>server.close(resolve));store.close()
}
