// KOMP-IDENTITY-001 / ID-001. Protocol validation is delegated to openid-client.
import * as client from 'openid-client'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const ISSUER='https://auth.komplyint.fi'
export const ADMIN_ORIGIN='https://admin.komplyint.fi'
const REDIRECT=ADMIN_ORIGIN+'/auth/callback'
const FLOW='__Host-komplyint_admin_flow', SESSION='__Host-komplyint_admin_session'
const FLOW_TTL=5*60*1000, SESSION_TTL=15*60*1000, IDLE_TTL=5*60*1000
const ID=/^[A-Za-z0-9._:-]{1,256}$/, EMAIL=/^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/
const sha=v=>createHash('sha256').update(v).digest('hex')
const random=()=>randomBytes(32).toString('base64url')
const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&/^[A-Za-z0-9_-]+$/.test(a)&&/^[A-Za-z0-9_-]+$/.test(b)&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b))
const css=readFileSync(new URL('./identity.css',import.meta.url),'utf8')
export const logo=readFileSync(new URL('./komplyint-logo.svg',import.meta.url),'utf8')
export const googleArtwork=readFileSync(new URL('./google-continue.png',import.meta.url))
export function readOidcConfig(env=process.env){
  if(env.KOMP_INSIGHTS_AUTH_MODE!=='oidc')return null
  const clientId=(env.KOMP_INSIGHTS_OIDC_CLIENT_ID||'').trim(), subject=(env.KOMP_INSIGHTS_OWNER_SUBJECT||'').trim(), email=(env.KOMP_INSIGHTS_OWNER_EMAIL||'').trim().toLowerCase()
  if(!ID.test(clientId)||!ID.test(subject)||!EMAIL.test(email)||email.length>254)return null
  // Match SmartPloy's operator-configured direct IdP pattern. No browser
  // supplied provider ID, Google secret or account-linking policy.
  const rawId=(env.KOMP_INSIGHTS_GOOGLE_IDP_ID||'').trim()
  const googleIdp=env.KOMP_INSIGHTS_GOOGLE_ENABLED==='1'&&/^[0-9]{1,32}$/.test(rawId)?rawId:''
  const orgDomain=(env.KOMP_INSIGHTS_OIDC_ORG_DOMAIN||'').trim().toLowerCase()
  if(orgDomain&&!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(orgDomain))return null
  return Object.freeze({clientId,subject,email,googleIdp,orgDomain})
}
function cookie(req,name){
  const h=req.headers.cookie
  if(typeof h!=='string'||h.length>8192)return ''
  const values=h.split(';').map(x=>x.trim()).filter(x=>x.startsWith(name+'=')).map(x=>x.slice(name.length+1))
  return values.length===1&&/^[A-Za-z0-9_-]{43}$/.test(values[0])?values[0]:''
}
const setCookie=(name,value,ms)=>name+'='+value+'; Path=/; Max-Age='+Math.max(0,Math.floor(ms/1000))+'; Secure; HttpOnly; SameSite=Lax'
const clear=name=>setCookie(name,'',0)
const verified=(settings,claims,info)=>!!claims&&claims.iss===ISSUER&&claims.sub===settings.subject&&
  (claims.azp===undefined||claims.azp===settings.clientId)&&(!Array.isArray(claims.aud)||claims.aud.length===1||claims.azp===settings.clientId)&&
  Array.isArray(claims.amr)&&claims.amr.includes('mfa')&&!!info&&info.sub===settings.subject&&
  info.email_verified===true&&typeof info.email==='string'&&info.email.trim().toLowerCase()===settings.email
function page(settings,failed=false){
  const google=!!settings.googleIdp
  const googleForm=google?'<form class="google-form" method="post" action="/auth/login?provider=google"><button class="google-button" type="submit" aria-label="Continue with Google"><img src="/brand/google-continue.png" width="189" height="40" alt=""></button></form><div class="separator" aria-hidden="true"><span>or</span></div>':''
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>Komplyint ID · Insights</title><style>'+css+'</style></head><body><main class="identity-layout"><section class="story" aria-labelledby="story-title"><a class="brand" href="https://www.komplyint.fi/" aria-label="Komplyint home"><img src="/brand/komplyint.svg" width="1088" height="783" alt="Komplyint"></a><div class="story-copy"><h2 id="story-title">One view of your products.</h2><p>Review usage and outcomes across your Komplyint applications in one private workspace.</p></div><p class="story-foot">Aggregate insights. No private customer calculations.</p></section><section class="identity" aria-labelledby="signin-title"><p class="product-name">Komplyint ID / Insights</p><h1 id="signin-title">Sign in to Insights.</h1><p class="description">Use your authorized administrator account. Multifactor authentication is required.</p>'+(failed?'<p role="alert" class="notice">Sign-in could not be completed. Start a new sign-in, or check your administrator account and verification method.</p>':'')+'<div class="actions">'+googleForm+'<form method="post" action="/auth/login"><button class="primary" type="submit">Continue securely</button></form></div><p class="access-note">For authorized administrators only. Signing in does not grant access to customer workspaces.</p><div class="guest"><strong>Using a free business tool?</strong><p>No account or subscription is needed for free calculations.</p><a class="back" href="https://www.komplyint.fi/">Explore Komplyint</a></div></section><footer>Komplyint Oy · Private administration</footer></main></body></html>'
}

export function createOidcAdmin({env=process.env,clock=Date.now,fetchImpl=fetch,audit=(event)=>console.info(JSON.stringify({component:'insights-admin',event,time:new Date().toISOString()}))}={}){
  const settings=readOidcConfig(env)
  if(!settings)return null
  const flows=new Map(),sessions=new Map()
  let configuration
  // Only the pinned issuer and exact documented endpoints may receive requests.
  const allowed=new Set([ISSUER+'/.well-known/openid-configuration',ISSUER+'/oauth/v2/token',ISSUER+'/oauth/v2/keys',ISSUER+'/oidc/v1/userinfo'])
  const providerFetch=async(input,init)=>{
    const dest=new URL(input instanceof Request?input.url:input)
    if(!allowed.has(dest.href))throw Error('unexpected provider endpoint')
    return fetchImpl(input,{...init,redirect:'error'})
  }
  async function config(){
    if(!configuration)configuration=client.discovery(new URL(ISSUER),settings.clientId,{token_endpoint_auth_method:'none',id_token_signed_response_alg:'RS256'},client.None(),{
      timeout:8,execute:[client.enableNonRepudiationChecks],[client.customFetch]:providerFetch
    }).then(c=>{
      const m=c.serverMetadata()
      if(m.issuer!==ISSUER||m.authorization_endpoint!==ISSUER+'/oauth/v2/authorize'||m.token_endpoint!==ISSUER+'/oauth/v2/token'||m.jwks_uri!==ISSUER+'/oauth/v2/keys'||m.userinfo_endpoint!==ISSUER+'/oidc/v1/userinfo'||!m.code_challenge_methods_supported?.includes('S256'))throw Error('unexpected issuer metadata')
      return c
    }).catch(e=>{configuration=undefined;throw e})
    return configuration
  }
  function prune(){
    const now=clock()
    for(const [k,v] of flows)if(v.until<=now)flows.delete(k)
    for(const [k,v] of sessions)if(v.until<=now||v.last+IDLE_TTL<=now)sessions.delete(k)
  }
  function principal(req){
    prune()
    const c=cookie(req,SESSION), record=c?sessions.get(sha(c)):null
    if(!record||record.sub!==settings.subject||record.email!==settings.email)return null
    record.last=clock()
    return Object.freeze({sub:record.sub,email:record.email,role:'owner'})
  }
  function revoke(req){const c=cookie(req,SESSION);if(c)sessions.delete(sha(c))}
  function redirect(res,send,location,cookies=[]){
    res.setHeader('Location',location)
    if(cookies.length)res.setHeader('Set-Cookie',cookies)
    return send(res,303,'','text/plain; charset=utf-8')
  }
  const pageKind=settings.googleIdp?'identity-google':'identity'
  function failed(res,send,status=403){audit('login_denied');return send(res,status,page(settings,true),'text/html; charset=utf-8',pageKind)}
  async function handle(req,res,url,send,deny){
    if(req.headers.host!=='admin.komplyint.fi')return deny(res)
    if(req.method==='GET'&&(url.pathname==='/auth/sign-in'||url.pathname==='/auth/logged-out')&&!url.search){
      return send(res,200,page(settings),'text/html; charset=utf-8',pageKind)
    }
    if(req.method==='POST'&&url.pathname==='/auth/login'){
      req.resume()
      if(req.headers.origin!==ADMIN_ORIGIN)return deny(res,403)
      const google=url.search==='?provider=google'
      if(url.search&&!google||google&&!settings.googleIdp)return deny(res)
      prune()
      const old=cookie(req,FLOW);if(old)flows.delete(sha(old))
      if(flows.size>=64)return send(res,429,page(settings,true),'text/html; charset=utf-8',pageKind)
      revoke(req)
      try{
        const c=await config()
        if(flows.size>=64)return send(res,429,page(settings,true),'text/html; charset=utf-8',pageKind)
        const token=random(),state=client.randomState(),nonce=client.randomNonce(),verifier=client.randomPKCECodeVerifier()
        const challenge=await client.calculatePKCECodeChallenge(verifier)
        if(flows.size>=64)return send(res,429,page(settings,true),'text/html; charset=utf-8',pageKind)
        const scopes=['openid','email']
        if(settings.orgDomain)scopes.push('urn:zitadel:iam:org:domain:primary:'+settings.orgDomain)
        if(google)scopes.push('urn:zitadel:iam:org:idp:id:'+settings.googleIdp)
        const to=client.buildAuthorizationUrl(c,{redirect_uri:REDIRECT,scope:scopes.join(' '),response_type:'code',code_challenge:challenge,code_challenge_method:'S256',state,nonce,prompt:'login',max_age:'300'})
        flows.set(sha(token),{state,nonce,verifier,until:clock()+FLOW_TTL})
        audit('login_started')
        return redirect(res,send,to.href,[setCookie(FLOW,token,FLOW_TTL),clear(SESSION)])
      }catch{return failed(res,send,503)}
    }
    if(req.method==='GET'&&url.pathname==='/auth/callback'){
      prune()
      const token=cookie(req,FLOW),key=token?sha(token):'',flow=flows.get(key)
      // State mismatch or a foreign browser must not consume a legitimate flow.
      const state=url.searchParams.get('state')
      if(!flow||url.search.length>8192||url.searchParams.getAll('state').length!==1||!equal(state,flow.state))return failed(res,send)
      flows.delete(key)
      res.setHeader('Set-Cookie',[clear(FLOW)])
      if(url.searchParams.getAll('code').length!==1||url.searchParams.has('error'))return failed(res,send)
      try{
        const c=await config()
        const callback=new URL(REDIRECT);callback.search=url.search
        const tokens=await client.authorizationCodeGrant(c,callback,{pkceCodeVerifier:flow.verifier,expectedState:flow.state,expectedNonce:flow.nonce,idTokenExpected:true,maxAge:300})
        const claims=tokens.claims()
        if(!claims||claims.sub!==settings.subject||!Array.isArray(claims.amr)||!claims.amr.includes('mfa'))return failed(res,send)
        const info=await client.fetchUserInfo(c,tokens.access_token,claims.sub)
        if(!verified(settings,claims,info))return failed(res,send)
        prune()
        if(sessions.size>=32)return failed(res,send,429)
        const now=clock(),until=Math.min(now+SESSION_TTL,Number(claims.exp)*1000)
        if(!Number.isFinite(until)||until<=now)return failed(res,send)
        revoke(req)
        const s=random()
        sessions.set(sha(s),{sub:settings.subject,email:settings.email,last:now,until})
        audit('login_allowed')
        return redirect(res,send,'/admin/analytics',[clear(FLOW),setCookie(SESSION,s,until-now)])
      }catch{return failed(res,send)}
    }
    if(req.method==='POST'&&url.pathname==='/auth/logout'&&!url.search){
      req.resume()
      if(req.headers.origin!==ADMIN_ORIGIN)return deny(res,403)
      revoke(req)
      const flow=cookie(req,FLOW);if(flow)flows.delete(sha(flow))
      audit('local_logout')
      return redirect(res,send,'/auth/logged-out',[clear(FLOW),clear(SESSION)])
    }
    return deny(res)
  }
  return Object.freeze({principal,handle})
}
