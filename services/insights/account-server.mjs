// Separate relying application; no Insights store, metrics, producer grants,
// billing, workspace mutations, or admin routes. Disabled without dedicated IDs.
import http from 'node:http'
import { pathToFileURL } from 'node:url'
import { createIdentitySession, ACCOUNT_ORIGIN } from './identity-session.mjs'
import { renderAccount, logo, googleArtwork } from './identity-view.mjs'
import { send, deny } from './identity-response.mjs'
const ID=/^[A-Za-z0-9._:-]{1,256}$/, ORG=/^[0-9]{1,32}$/
export function readAccountConfig(env=process.env){
  if(env.KOMP_ACCOUNT_ENABLED!=='1')return null
  const clientId=(env.KOMP_ACCOUNT_OIDC_CLIENT_ID||'').trim(), orgId=(env.KOMP_ACCOUNT_ORG_ID||'').trim()
  const adminClient=(env.KOMP_ACCOUNT_ADMIN_CLIENT_ID||'').trim(), adminOrg=(env.KOMP_ACCOUNT_ADMIN_ORG_ID||'').trim()
  if(!ID.test(clientId)||!ID.test(adminClient)||clientId===adminClient||clientId==='403475991286054915'||!ORG.test(orgId)||!ORG.test(adminOrg)||orgId===adminOrg)return null
  const rawId=(env.KOMP_ACCOUNT_GOOGLE_IDP_ID||'').trim()
  const googleIdp=env.KOMP_ACCOUNT_GOOGLE_ENABLED==='1'&&ORG.test(rawId)?rawId:''
  const orgDomain=(env.KOMP_ACCOUNT_ORG_DOMAIN||'').trim().toLowerCase()
  if(orgDomain&&!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(orgDomain))return null
  return Object.freeze({clientId,orgId,orgDomain,googleIdp,registration:env.KOMP_ACCOUNT_REGISTRATION_ENABLED==='1'})
}
export function createAccountServer({env=process.env,clock=Date.now,fetchImpl=fetch,audit=(event)=>console.info(JSON.stringify({component:'komplyint-account',event,time:new Date().toISOString()}))}={}){
  const oidc=createIdentitySession({settings:readAccountConfig(env),kind:'customer',clock,fetchImpl,audit})
  const server=http.createServer({requestTimeout:10000,headersTimeout:7000,maxHeaderSize:24576},async(req,res)=>{
    try{
      const url=new URL(req.url,'http://account.invalid')
      if(url.origin!=='http://account.invalid'||req.url.startsWith('//'))return deny(res,400)
      if(req.method==='GET'&&url.pathname==='/healthz'&&!url.search)return send(res,200,{ok:true})
      if(!oidc||req.headers.host!==new URL(ACCOUNT_ORIGIN).host)return deny(res)
      if(req.method==='GET'&&url.pathname==='/brand/komplyint.svg'&&!url.search)return send(res,200,logo,'image/svg+xml')
      if(req.method==='GET'&&url.pathname==='/brand/google-continue.png'&&!url.search)return send(res,200,googleArtwork,'image/png')
      if(url.pathname.startsWith('/auth/'))return await oidc.handle(req,res,url,send,deny)
      if(req.method==='GET'&&(url.pathname==='/'||url.pathname==='/account')&&!url.search){
        const p=oidc.principal(req)
        if(!p||p.role!=='customer'){res.setHeader('Location','/auth/sign-in');return send(res,303,'','text/plain; charset=utf-8')}
        return send(res,200,renderAccount(p.email),'text/html; charset=utf-8','admin')
      }
      return deny(res)
    }catch{if(!res.headersSent)send(res,503,{ok:false,error:'service_unavailable'});else res.end()}
  })
  server.keepAliveTimeout=5000;server.maxRequestsPerSocket=100
  return server
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  process.umask(0o077)
  const s=createAccountServer()
  s.listen(Number(process.env.PORT||18100),process.env.HOST||'127.0.0.1',()=>console.info('Komplyint account candidate ready; explicit configuration required'))
  const stop=()=>s.close(()=>process.exit(0))
  process.once('SIGTERM',stop);process.once('SIGINT',stop)
}
