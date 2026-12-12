// KOMP-IDENTITY-001 ID-003B. Read-only, operator/CI gate.
// Uses ZITADEL's exact v4.22.0 settings and provider APIs. No provider
// mutation, credentials in arguments, automatic account linking or login.
import {constants,openSync,fstatSync,readFileSync,closeSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

const ISSUER='https://auth.komplyint.fi'
const ID=/^[0-9]{1,32}$/
const DOMAIN=/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const AUTO_OFF='AUTO_LINKING_OPTION_UNSPECIFIED'
const GOOGLE='IDENTITY_PROVIDER_TYPE_GOOGLE'
const fail=code=>{throw new Error(code)}
const require=(condition,code)=>{if(!condition)fail(code)}
const off=options=>options&&options.isAutoCreation!==true&&options.isAutoUpdate!==true&&
  (options.autoLinking===undefined||options.autoLinking===AUTO_OFF)
const list=value=>{require(value===undefined||Array.isArray(value),'INVALID_PROVIDER_LIST');return value||[]}

async function json(response){
  require(response.ok,'PROVIDER_READ_FAILED_'+response.status)
  require(response.body,'EMPTY_PROVIDER_RESPONSE')
  const reader=response.body.getReader()
  const buffers=[]
  let total=0
  try{
    while(true){
      const {done,value}=await reader.read()
      if(done)break
      total+=value.byteLength
      require(total<=512*1024,'PROVIDER_RESPONSE_TOO_LARGE')
      buffers.push(Buffer.from(value))
    }
    return JSON.parse(Buffer.concat(buffers).toString('utf8'))
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
}

export async function verifyCustomerGoogle({customerOrg,adminOrg,googleId,token,fetchImpl=fetch}){
  require(ID.test(customerOrg||'')&&ID.test(adminOrg||'')&&ID.test(googleId||'')&&customerOrg!==adminOrg,'INVALID_DISTINCT_ORGANIZATIONS_OR_PROVIDER')
  require(typeof token==='string'&&/^[\x21-\x7e]{16,8192}$/.test(token),'INVALID_READ_CREDENTIAL')
  // Only explicitly enumerated provider reads, including the read-only
  // organization-domain search. Never allow a caller-provided issuer/URL.
  const read=async(path,org,body)=>{
    const u=new URL(path,ISSUER)
    require(u.origin===ISSUER,'UNEXPECTED_ISSUER')
    const response=await fetchImpl(u,{method:body===undefined?'GET':'POST',
      headers:{authorization:'Bearer '+token,'x-zitadel-orgid':org,accept:'application/json',
        ...(body===undefined?{}:{'content-type':'application/json'})},
      redirect:'error',signal:AbortSignal.timeout(10000),...(body===undefined?{}:{body:JSON.stringify(body)})})
    return json(response)
  }
  const customer=(await read('/management/v1/orgs/me',customerOrg)).org
  require(customer?.id===customerOrg&&customer.state==='ORG_STATE_ACTIVE','CUSTOMER_ORG_NOT_ACTIVE')
  const domain=customer.primaryDomain
  require(typeof domain==='string'&&DOMAIN.test(domain),'INVALID_PRIMARY_DOMAIN')
  const domains=await read('/management/v1/orgs/me/domains/_search',customerOrg,{query:{limit:100}})
  require(Array.isArray(domains.result)&&domains.result.some(d=>d.domainName===domain&&d.isPrimary===true&&d.isVerified===true),'PRIMARY_DOMAIN_NOT_VERIFIED')
  const admin=(await read('/management/v1/orgs/me',adminOrg)).org
  require(admin?.id===adminOrg&&admin.state==='ORG_STATE_ACTIVE','ADMIN_ORG_NOT_ACTIVE')

  const settings=async org=>(await read('/v2/settings/login?ctx.orgId='+org,org)).settings
  const providers=async org=>list((await read('/v2/settings/login/idps?ctx.orgId='+org,org)).identityProviders)
  const policy=await settings(customerOrg)
  require(policy?.resourceOwnerType==='RESOURCE_OWNER_TYPE_ORG'&&policy.allowRegister===true&&policy.allowExternalIdp===true&&policy.allowLocalAuthentication===true,'CUSTOMER_POLICY_NOT_EXPLICIT')
  const adminPolicy=await settings(adminOrg)
  require(adminPolicy&&adminPolicy.allowRegister!==true,'ADMIN_LOCAL_REGISTRATION_ENABLED')
  const active=await providers(customerOrg)
  require(active.length===1&&active[0]?.id===googleId&&active[0]?.type===GOOGLE,'CUSTOMER_PROVIDER_NOT_EXACTLY_SELECTED_GOOGLE')
  require(active[0].options?.isCreationAllowed===true&&off(active[0].options),'UNSAFE_CUSTOMER_PROVIDER_OPTIONS')

  const adminProviders=await providers(adminOrg)
  require(adminProviders.every(p=>p?.id!==googleId),'CUSTOMER_PROVIDER_SHARED_WITH_ADMIN')
  require(adminProviders.every(p=>p?.options&&p.options.isCreationAllowed!==true&&p.options.isAutoCreation!==true&&
    (p.options.autoLinking===undefined||p.options.autoLinking===AUTO_OFF)),'ADMIN_EXTERNAL_REGISTRATION_OR_AUTOLINK_ENABLED')
  const detail=(await read('/v2/idps/'+googleId,customerOrg)).idp
  require(detail?.id===googleId&&detail.state==='IDP_STATE_ACTIVE'&&detail.type==='IDP_TYPE_GOOGLE'&&detail.details?.resourceOwner===customerOrg,'GOOGLE_PROVIDER_NOT_CUSTOMER_OWNED')
  require(detail.config?.options?.isCreationAllowed===true&&off(detail.config.options),'UNSAFE_GOOGLE_PROVIDER_DETAIL_OPTIONS')
  const scopes=detail.config?.google?.scopes
  require(Array.isArray(scopes)&&scopes.includes('openid')&&scopes.includes('profile')&&scopes.includes('email')&&
    scopes.every(s=>['openid','profile','email'].includes(s)),'UNAPPROVED_GOOGLE_SCOPES')
  require(typeof detail.config.google.clientId==='string'&&detail.config.google.clientId.length>0,'GOOGLE_CLIENT_NOT_CONFIGURED')
  // This is intentionally metadata readiness, not proof of Google OAuth
  // credentials, callback registration, user verification or payment.
  return Object.freeze({status:'METADATA_READY',customerOrg,adminOrg,googleId,primaryDomain:domain,
    googleCallback:ISSUER+'/idps/callback',liveGoogleAuthentication:'NOT_VERIFIED'})
}

function readCredential(path){
  require(typeof path==='string'&&path.startsWith('/'),'ABSOLUTE_READ_TOKEN_FILE_REQUIRED')
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const stat=fstatSync(fd)
    require(stat.isFile()&&stat.uid===process.geteuid()&&(stat.mode&0o077)===0&&stat.size>=16&&stat.size<=8193,'READ_TOKEN_FILE_NOT_PRIVATE')
    return readFileSync(fd,'utf8').trim()
  }finally{closeSync(fd)}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    require(process.argv.length===2,'USE_ENV_IDS_AND_PRIVATE_TOKEN_FILE_ONLY')
    const result=await verifyCustomerGoogle({
      customerOrg:process.env.KOMP_ACCOUNT_ORG_ID,adminOrg:process.env.KOMP_ACCOUNT_ADMIN_ORG_ID,
      googleId:process.env.KOMP_ACCOUNT_GOOGLE_IDP_ID,
      token:readCredential(process.env.KOMP_PROVIDER_READ_TOKEN_FILE)
    })
    console.log(JSON.stringify(result))
  }catch(error){
    // No raw provider data, network error URLs, headers or secret values.
    const code=typeof error?.message==='string'&&/^[A-Z_0-9]{1,120}$/.test(error.message)?error.message:'READINESS_CHECK_FAILED'
    console.error('BLOCKED: '+code)
    process.exitCode=1
  }
}
