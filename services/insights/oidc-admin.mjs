// Owner-only adapter. Customer registration is never enabled in this process.
import { createIdentitySession } from './identity-session.mjs'
export { ISSUER, ADMIN_ORIGIN } from './identity-session.mjs'
export { logo, googleArtwork } from './identity-view.mjs'
const ID=/^[A-Za-z0-9._:-]{1,256}$/, EMAIL=/^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/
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
export function createOidcAdmin({env=process.env,clock=Date.now,fetchImpl=fetch,audit=(event)=>console.info(JSON.stringify({component:'insights-admin',event,time:new Date().toISOString()}))}={}){
  return createIdentitySession({settings:readOidcConfig(env),kind:'admin',clock,fetchImpl,audit})
}
