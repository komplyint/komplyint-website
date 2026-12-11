import http from 'node:http'
import { readFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadGrants, authenticateProducer, eventError, readFilters } from './contract.mjs'
import { openStore } from './store.mjs'
import { renderDashboard } from './dashboard.mjs'
import { verifyKomplyintAdmin } from './admin-access.mjs'
import { createOidcAdmin, logo, googleArtwork } from './oidc-admin.mjs'

const headers={'Cache-Control':'private, no-store, max-age=0','X-Robots-Tag':'noindex, nofollow, noarchive','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",'Permissions-Policy':'camera=(), microphone=(), geolocation=()'}
function send(res,status,value,contentType='application/json; charset=utf-8',pageKind=''){
  const body=contentType.startsWith('application/json')?JSON.stringify(value):value
  // Same-origin form navigation must retain a real Origin header; cross-origin
  // referrers remain forbidden. Only the identity entry may follow a form
  // redirect to our single pinned HTTPS issuer. API/callback defaults stay strict.
  const identity=pageKind==='identity'||pageKind==='identity-google'
  const pageHeaders=identity||pageKind==='admin'?{'Referrer-Policy':'same-origin'}:{}
  if(identity)pageHeaders['Content-Security-Policy']=headers['Content-Security-Policy'].replace("form-action 'self';","form-action 'self' https://auth.komplyint.fi"+(pageKind==='identity-google'?" https://accounts.google.com":"")+";")
  res.writeHead(status,{...headers,...pageHeaders,'Content-Type':contentType,'Content-Length':Buffer.byteLength(body)})
  res.end(body)
}
const deny=(res,status=404)=>send(res,status,{ok:false,error:'not_available'})
function boundedBody(req,limit=2048){
  return new Promise((resolve,reject)=>{
    const declared=req.headers['content-length']
    if(declared!==undefined&&(!/^\d+$/.test(declared)||Number(declared)>limit)){req.resume();reject(Object.assign(Error('too large'),{status:413}));return}
    let bytes=0,ended=false;const chunks=[]
    req.on('data',chunk=>{
      if(ended)return
      bytes+=chunk.length
      if(bytes>limit){ended=true;chunks.length=0;reject(Object.assign(Error('too large'),{status:413}));return}
      chunks.push(chunk)
    })
    req.on('end',()=>{if(!ended){ended=true;try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))}catch{reject(Object.assign(Error('bad json'),{status:400}))}}})
    req.on('error',()=>{if(!ended){ended=true;reject(Object.assign(Error('request error'),{status:400}))}})
    req.on('aborted',()=>{if(!ended){ended=true;reject(Object.assign(Error('request aborted'),{status:400}))}})
  })
}
export function createInsightsServer({store,grants,environment,adminOptions={},clock=Date.now,maxPerMinute=120}){
  const limits=new Map()
  const env=adminOptions.env||process.env
  const authMode=env.KOMP_INSIGHTS_AUTH_MODE||'cloudflare'
  const oidc=authMode==='oidc'?createOidcAdmin({env,clock,fetchImpl:adminOptions.oidcFetchImpl||fetch,audit:adminOptions.audit}):null
  const server=http.createServer({requestTimeout:10000,headersTimeout:7000,maxHeaderSize:24576},async(req,res)=>{
    try{
      const url=new URL(req.url,'http://insights.invalid')
      if(url.origin!=='http://insights.invalid'||req.url.startsWith('//'))return deny(res,400)
      if(req.method==='GET'&&url.pathname==='/healthz'&&!url.search)return send(res,200,{ok:true})
      if(req.method==='GET'&&url.pathname==='/brand/komplyint.svg'&&!url.search)return send(res,200,logo,'image/svg+xml')
      if(req.method==='GET'&&url.pathname==='/brand/google-continue.png'&&!url.search)return send(res,200,googleArtwork,'image/png')
      if(url.pathname.startsWith('/auth/'))return oidc?await oidc.handle(req,res,url,send,deny):deny(res)
      if(req.method==='POST'&&url.pathname==='/_ingest/v1/events'&&!url.search){
        const now=clock()
        const g=authenticateProducer(req.headers.authorization,grants,now)
        if(!g){req.resume();return deny(res,401)}
        const minute=Math.floor(now/60000),old=limits.get(g.id),n=old?.minute===minute?old.n:0
        if(n>=maxPerMinute){req.resume();return send(res,429,{ok:false,error:'rate_limit'})}
        limits.set(g.id,{minute,n:n+1})
        if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']||'')){req.resume();return deny(res,415)}
        let e
        try{e=await boundedBody(req)}catch(err){return deny(res,err.status||400)}
        const error=eventError(e,g,environment)
        if(error)return send(res,422,{ok:false,error})
        const result=store.record(e,now)
        if(result==='conflict')return send(res,409,{ok:false,error:'event_id_conflict'})
        if(result==='quota')return send(res,429,{ok:false,error:'daily_quota'})
        return send(res,result==='accepted'?201:200,{ok:true,duplicate:result==='duplicate'})
      }
      if(req.method==='GET'&&['/admin','/admin/analytics','/admin/analytics/data'].includes(url.pathname)){
        // The same server-side signed origin verification used by the existing
        // private-admin candidate. Never trust a forwarded email or query identity.
        const principal=authMode==='oidc'?(req.headers.host==='admin.komplyint.fi'?oidc?.principal(req):null):authMode==='cloudflare'?await verifyKomplyintAdmin(req.headers['cf-access-jwt-assertion']||'',{...adminOptions,now:clock()}):null
        if(!principal){
          if(oidc&&req.headers.host==='admin.komplyint.fi'&&!url.pathname.endsWith('/data')){res.setHeader('Location','/auth/sign-in');return send(res,303,'','text/plain; charset=utf-8')}
          return deny(res)
        }
        let filters
        try{filters=readFilters(url,environment)}catch{return send(res,400,{ok:false,error:'invalid_filter'})}
        const data=store.summary(filters,grants,clock())
        if(url.pathname.endsWith('/data'))return send(res,200,data)
        return send(res,200,renderDashboard(data,{signOut:authMode==='oidc'}),'text/html; charset=utf-8','admin')
      }
      return deny(res)
    }catch{if(!res.headersSent)send(res,503,{ok:false,error:'service_unavailable'});else res.end()}
  })
  server.keepAliveTimeout=5000
  server.maxRequestsPerSocket=100
  return server
}
function main(){
  process.umask(0o077)
  const environment=process.env.KOMP_INSIGHTS_ENVIRONMENT||'staging'
  const file=process.env.KOMP_INSIGHTS_GRANTS_FILE
  const grants=loadGrants(file?JSON.parse(readFileSync(file,'utf8')):[],environment,{productionEnabled:process.env.KOMP_INSIGHTS_PRODUCTION_ENABLED==='1'})
  const dbPath=process.env.KOMP_INSIGHTS_DB||'/data/'+environment+'.sqlite'
  mkdirSync(dirname(dbPath),{recursive:true,mode:0o700})
  const store=openStore(dbPath,environment)
  store.prune()
  const server=createInsightsServer({store,grants,environment})
  const timer=setInterval(()=>{try{store.prune()}catch{console.error('insights retention maintenance failed');server.close(()=>{store.close();process.exit(1)})}},3600000);timer.unref()
  server.listen(Number(process.env.PORT||18100),process.env.HOST||'127.0.0.1',()=>console.log('Komplyint Insights ready ('+environment+'); no automatic producer activation'))
  const stop=()=>{clearInterval(timer);server.close(()=>{store.close();process.exit(0)})}
  process.once('SIGTERM',stop);process.once('SIGINT',stop)
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main()
