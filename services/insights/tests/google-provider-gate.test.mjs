import test from 'node:test'
import assert from 'node:assert/strict'
import {verifyCustomerGoogle} from '../google-provider-gate.mjs'

const customerOrg='101',adminOrg='202',googleId='303',token='fixture-read-token-only-123'
const domain='customers.auth.komplyint.fi'
const off='AUTO_LINKING_OPTION_UNSPECIFIED'
const options={isCreationAllowed:true,isLinkingAllowed:true,isAutoCreation:false,isAutoUpdate:false,autoLinking:off}
function fixture(){
  return {
    customer:{org:{id:customerOrg,state:'ORG_STATE_ACTIVE',primaryDomain:domain}},
    domains:{result:[{domainName:domain,isVerified:true,isPrimary:true}]},
    admin:{org:{id:adminOrg,state:'ORG_STATE_ACTIVE'}},
    customerPolicy:{settings:{resourceOwnerType:'RESOURCE_OWNER_TYPE_ORG',allowRegister:true,allowExternalIdp:true,allowLocalAuthentication:true}},
    adminPolicy:{settings:{allowRegister:false}},
    customerProviders:{identityProviders:[{id:googleId,type:'IDENTITY_PROVIDER_TYPE_GOOGLE',options:{...options}}]},
    adminProviders:{identityProviders:[]},
    detail:{idp:{id:googleId,type:'IDP_TYPE_GOOGLE',state:'IDP_STATE_ACTIVE',details:{resourceOwner:customerOrg},config:{options:{...options},google:{clientId:'fixture.apps.googleusercontent.com',scopes:['openid','profile','email']}}}}
  }
}
function fetchFixture(data,requests=[]){
  return async(u,init)=>{
    assert.equal(u.origin,'https://auth.komplyint.fi')
    assert.equal(init.redirect,'error')
    assert.equal(init.headers.authorization,'Bearer '+token)
    assert.equal(u.href.includes(token),false)
    const org=init.headers['x-zitadel-orgid']
    assert.ok([customerOrg,adminOrg].includes(org))
    const admin=org===adminOrg
    requests.push({path:u.pathname,method:init.method,org})
    if(u.pathname==='/management/v1/orgs/me')return Response.json(admin?data.admin:data.customer)
    if(u.pathname==='/management/v1/orgs/me/domains/_search'){assert.equal(init.method,'POST');assert.equal(org,customerOrg);assert.deepEqual(JSON.parse(init.body),{query:{limit:100}});return Response.json(data.domains)}
    if(u.pathname==='/v2/settings/login'){assert.equal(u.searchParams.get('ctx.orgId'),org);return Response.json(admin?data.adminPolicy:data.customerPolicy)}
    if(u.pathname==='/v2/settings/login/idps'){assert.equal(u.searchParams.get('ctx.orgId'),org);return Response.json(admin?data.adminProviders:data.customerProviders)}
    if(u.pathname==='/v2/idps/'+googleId){assert.equal(org,customerOrg);return Response.json(data.detail)}
    throw Error('unexpected path')
  }
}
const run=(data,args={})=>verifyCustomerGoogle({customerOrg,adminOrg,googleId,token,fetchImpl:fetchFixture(data),...args})
test('metadata-ready receipt is bounded, no credential values and no mutation',async()=>{
  const requests=[]
  const result=await run(fixture(),{fetchImpl:fetchFixture(fixture(),requests)})
  assert.deepEqual(result,{status:'METADATA_READY',customerOrg,adminOrg,googleId,primaryDomain:domain,googleCallback:'https://auth.komplyint.fi/idps/callback',liveGoogleAuthentication:'NOT_VERIFIED'})
  assert.equal(requests.length,8)
  assert.equal(requests.filter(x=>x.method==='POST').length,1)
  assert.equal(requests.find(x=>x.method==='POST').path,'/management/v1/orgs/me/domains/_search')
  assert.doesNotMatch(JSON.stringify(result),/token|clientId|secret/i)
})
for(const [name,change,error] of [
  ['foreign organization',d=>d.customer.org.id='999','CUSTOMER_ORG_NOT_ACTIVE'],
  ['unverified domain',d=>d.domains.result[0].isVerified=false,'PRIMARY_DOMAIN_NOT_VERIFIED'],
  ['inherited policy',d=>d.customerPolicy.settings.resourceOwnerType='RESOURCE_OWNER_TYPE_INSTANCE','CUSTOMER_POLICY_NOT_EXPLICIT'],
  ['registration disabled',d=>d.customerPolicy.settings.allowRegister=false,'CUSTOMER_POLICY_NOT_EXPLICIT'],
  ['admin signup enabled',d=>d.adminPolicy.settings.allowRegister=true,'ADMIN_LOCAL_REGISTRATION_ENABLED'],
  ['duplicate Google',d=>d.customerProviders.identityProviders.push({...d.customerProviders.identityProviders[0],id:'999'}),'CUSTOMER_PROVIDER_NOT_EXACTLY_SELECTED_GOOGLE'],
  ['wrong Google',d=>d.customerProviders.identityProviders[0].id='999','CUSTOMER_PROVIDER_NOT_EXACTLY_SELECTED_GOOGLE'],
  ['wrong type',d=>d.customerProviders.identityProviders[0].type='IDENTITY_PROVIDER_TYPE_OIDC','CUSTOMER_PROVIDER_NOT_EXACTLY_SELECTED_GOOGLE'],
  ['Google disabled',d=>d.customerProviders.identityProviders=[],'CUSTOMER_PROVIDER_NOT_EXACTLY_SELECTED_GOOGLE'],
  ['customer auto creation',d=>d.customerProviders.identityProviders[0].options.isAutoCreation=true,'UNSAFE_CUSTOMER_PROVIDER_OPTIONS'],
  ['customer email auto linking',d=>d.customerProviders.identityProviders[0].options.autoLinking='AUTO_LINKING_OPTION_EMAIL','UNSAFE_CUSTOMER_PROVIDER_OPTIONS'],
  ['customer auto update',d=>d.customerProviders.identityProviders[0].options.isAutoUpdate=true,'UNSAFE_CUSTOMER_PROVIDER_OPTIONS'],
  ['Google shared with admin',d=>d.adminProviders.identityProviders=[{id:googleId,options:{}}],'CUSTOMER_PROVIDER_SHARED_WITH_ADMIN'],
  ['admin external signup',d=>d.adminProviders.identityProviders=[{id:'999',options:{isCreationAllowed:true}}],'ADMIN_EXTERNAL_REGISTRATION_OR_AUTOLINK_ENABLED'],
  ['admin auto linking',d=>d.adminProviders.identityProviders=[{id:'999',options:{autoLinking:'AUTO_LINKING_OPTION_USERNAME'}}],'ADMIN_EXTERNAL_REGISTRATION_OR_AUTOLINK_ENABLED'],
  ['foreign provider owner',d=>d.detail.idp.details.resourceOwner=adminOrg,'GOOGLE_PROVIDER_NOT_CUSTOMER_OWNED'],
  ['disabled provider',d=>d.detail.idp.state='IDP_STATE_INACTIVE','GOOGLE_PROVIDER_NOT_CUSTOMER_OWNED'],
  ['unsafe detail',d=>d.detail.idp.config.options.isAutoCreation=true,'UNSAFE_GOOGLE_PROVIDER_DETAIL_OPTIONS'],
  ['excessive scopes',d=>d.detail.idp.config.google.scopes.push('https://www.googleapis.com/auth/drive'),'UNAPPROVED_GOOGLE_SCOPES'],
  ['unconfigured client',d=>d.detail.idp.config.google.clientId='','GOOGLE_CLIENT_NOT_CONFIGURED']
])test(name+' blocks metadata readiness',async()=>{const data=fixture();change(data);await assert.rejects(run(data),new RegExp(error))})
test('same org, invalid ID, absent credential and upstream access denial fail closed',async()=>{
  await assert.rejects(run(fixture(),{adminOrg:customerOrg}),/INVALID_DISTINCT/)
  await assert.rejects(run(fixture(),{googleId:'https://evil.invalid'}),/INVALID_DISTINCT/)
  await assert.rejects(run(fixture(),{token:''}),/INVALID_READ_CREDENTIAL/)
  await assert.rejects(run(fixture(),{fetchImpl:async()=>new Response('{}',{status:403})}),/PROVIDER_READ_FAILED_403/)
  await assert.rejects(run(fixture(),{fetchImpl:async()=>new Response('x'.repeat(513*1024))}),/PROVIDER_RESPONSE_TOO_LARGE/)
})
