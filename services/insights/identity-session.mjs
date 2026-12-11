// Extracted from the qualified Insights owner OIDC adapter; kind is fixed by
// the entrypoint, never by URL/query/header. Protocol validation stays in openid-client.
import * as client from 'openid-client'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { renderIdentity } from './identity-view.mjs'
export const ISSUER='https://auth.komplyint.fi'
export const ADMIN_ORIGIN='https://admin.komplyint.fi'
export const ACCOUNT_ORIGIN='https://account.komplyint.fi'
export const ORG_CLAIM='urn:zitadel:iam:user:resourceowner:id'
const FLOW_TTL=5*60*1000, SESSION_TTL=15*60*1000, IDLE_TTL=5*60*1000
const ID=/^[A-Za-z0-9._:-]{1,256}$/, EMAIL=/^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/
const sha=v=>createHash('sha256').update(v).digest('hex')
const random=()=>randomBytes(32).toString('base64url')
const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&/^[A-Za-z0-9_-]+$/.test(a)&&/^[A-Za-z0-9_-]+$/.test(b)&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b))
function cookie(req,name){
  const h=req.headers.cookie
  if(typeof h!=='string'||h.length>8192)return ''
  const values=h.split(';').map(x=>x.trim()).filter(x=>x.startsWith(name+'=')).map(x=>x.slice(name.length+1))
  return values.length===1&&/^[A-Za-z0-9_-]{43}$/.test(values[0])?values[0]:''
}
const setCookie=(name,value,ms)=>name+'='+value+'; Path=/; Max-Age='+Math.max(0,Math.floor(ms/1000))+'; Secure; HttpOnly; SameSite=Lax'
const clear=name=>setCookie(name,'',0)
export function createIdentitySession({settings,kind,clock=Date.now,fetchImpl=fetch,audit=()=>{}}){
  if(!settings||!['admin','customer'].includes(kind))return null
  const customer=kind==='customer'
  const origin=customer?ACCOUNT_ORIGIN:ADMIN_ORIGIN
  const REDIRECT=origin+'/auth/callback'
  const FLOW=customer?'__Host-komplyint_account_flow':'__Host-komplyint_admin_flow'
  const SESSION=customer?'__Host-komplyint_account_session':'__Host-komplyint_admin_session'
  const registration=customer&&settings.registration
  const goodClaims=claims=>!!claims&&claims.iss===ISSUER&&
    (claims.azp===undefined||claims.azp===settings.clientId)&&(!Array.isArray(claims.aud)||claims.aud.length===1||claims.azp===settings.clientId)&&
    (customer?typeof claims.sub==='string'&&ID.test(claims.sub)&&claims[ORG_CLAIM]===settings.orgId:
      claims.sub===settings.subject&&Array.isArray(claims.amr)&&claims.amr.includes('mfa'))
  const verified=(claims,info)=>goodClaims(claims)&&!!info&&info.sub===claims.sub&&info.email_verified===true&&typeof info.email==='string'&&
    (customer?EMAIL.test(info.email)&&info.email.length<=254&&info[ORG_CLAIM]===settings.orgId:info.email.trim().toLowerCase()===settings.email)
  const page=(failed=false,signup=false)=>renderIdentity({customer,registration,signup,google:!!settings.googleIdp,failed})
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
    if(!record||(!customer&&(record.sub!==settings.subject||record.email!==settings.email)))return null
    record.last=clock()
    return Object.freeze({sub:record.sub,email:record.email,role:customer?'customer':'owner'})
  }
  function revoke(req){const c=cookie(req,SESSION);if(c)sessions.delete(sha(c))}
  function redirect(res,send,location,cookies=[]){
    res.setHeader('Location',location)
    if(cookies.length)res.setHeader('Set-Cookie',cookies)
    return send(res,303,'','text/plain; charset=utf-8')
  }
  const pageKind=settings.googleIdp?'identity-google':'identity'
  function failed(res,send,status=403,signup=false){audit('login_denied');return send(res,status,page(true,signup),'text/html; charset=utf-8',pageKind)}
  async function handle(req,res,url,send,deny){
    if(req.headers.host!==new URL(origin).host)return deny(res)
    if(req.method==='GET'&&(url.pathname==='/auth/sign-in'||url.pathname==='/auth/logged-out'||(registration&&url.pathname==='/auth/sign-up'))&&!url.search){
      return send(res,200,page(false,url.pathname==='/auth/sign-up'),'text/html; charset=utf-8',pageKind)
    }
    const signup=url.pathname==='/auth/signup'
    if(req.method==='POST'&&(url.pathname==='/auth/login'||(registration&&signup))){
      req.resume()
      if(req.headers.origin!==origin)return deny(res,403)
      const google=url.search==='?provider=google'
      if(url.search&&!google||google&&!settings.googleIdp)return deny(res)
      prune()
      const old=cookie(req,FLOW);if(old)flows.delete(sha(old))
      if(flows.size>=64)return send(res,429,page(true,signup),'text/html; charset=utf-8',pageKind)
      revoke(req)
      try{
        const c=await config()
        if(flows.size>=64)return send(res,429,page(true,signup),'text/html; charset=utf-8',pageKind)
        const token=random(),state=client.randomState(),nonce=client.randomNonce(),verifier=client.randomPKCECodeVerifier()
        const challenge=await client.calculatePKCECodeChallenge(verifier)
        if(flows.size>=64)return send(res,429,page(true,signup),'text/html; charset=utf-8',pageKind)
        const scopes=['openid','email']
        if(customer)scopes.push('urn:zitadel:iam:org:id:'+settings.orgId,'urn:zitadel:iam:user:resourceowner')
        if(settings.orgDomain)scopes.push('urn:zitadel:iam:org:domain:primary:'+settings.orgDomain)
        if(google)scopes.push('urn:zitadel:iam:org:idp:id:'+settings.googleIdp)
        const to=client.buildAuthorizationUrl(c,{redirect_uri:REDIRECT,scope:scopes.join(' '),response_type:'code',code_challenge:challenge,code_challenge_method:'S256',state,nonce,prompt:signup?'create':'login',max_age:'300'})
        flows.set(sha(token),{state,nonce,verifier,signup,until:clock()+FLOW_TTL})
        audit('login_started')
        return redirect(res,send,to.href,[setCookie(FLOW,token,FLOW_TTL),clear(SESSION)])
      }catch{return failed(res,send,503,signup)}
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
        if(!goodClaims(claims))return failed(res,send,403,flow.signup)
        const info=await client.fetchUserInfo(c,tokens.access_token,claims.sub)
        if(!verified(claims,info))return failed(res,send,403,flow.signup)
        prune()
        if(sessions.size>=32)return failed(res,send,429)
        const now=clock(),until=Math.min(now+SESSION_TTL,Number(claims.exp)*1000)
        if(!Number.isFinite(until)||until<=now)return failed(res,send)
        revoke(req)
        const s=random()
        sessions.set(sha(s),{sub:claims.sub,email:customer?info.email:settings.email,last:now,until})
        audit('login_allowed')
        return redirect(res,send,customer?'/account':'/admin/analytics',[clear(FLOW),setCookie(SESSION,s,until-now)])
      }catch{return failed(res,send)}
    }
    if(req.method==='POST'&&url.pathname==='/auth/logout'&&!url.search){
      req.resume()
      if(req.headers.origin!==origin)return deny(res,403)
      revoke(req)
      const flow=cookie(req,FLOW);if(flow)flows.delete(sha(flow))
      audit('local_logout')
      return redirect(res,send,'/auth/logged-out',[clear(FLOW),clear(SESSION)])
    }
    return deny(res)
  }
  return Object.freeze({principal,handle})
}
