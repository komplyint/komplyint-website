// KOMP-IDENTITY-001. One server-rendered, accessible identity interface.
import { readFileSync } from 'node:fs'
const css=readFileSync(new URL('./identity.css',import.meta.url),'utf8')
export const logo=readFileSync(new URL('./komplyint-logo.svg',import.meta.url),'utf8')
export const googleArtwork=readFileSync(new URL('./google-continue.png',import.meta.url))
const escapeHtml=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
function shell(content){
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>Komplyint ID</title><style>'+css+'</style></head><body><main class="identity-layout"><header class="identity-header"><a class="brand" href="https://www.komplyint.fi/" aria-label="Komplyint home"><img src="/brand/komplyint.svg" width="1088" height="783" alt="Komplyint"></a></header><section class="identity" aria-labelledby="signin-title">'+content+'</section><footer>Komplyint Oy <span aria-hidden="true">·</span> <a href="https://www.komplyint.fi/">Back to Komplyint</a></footer></main></body></html>'
}
export function renderIdentity({customer=false,registration=false,signup=false,google=false,failed=false}={}){
  const creating=customer&&registration&&signup
  const path=creating?'/auth/signup':'/auth/login'
  const toggle=customer&&registration?'<nav class="mode-switch" aria-label="Account access"><a href="/auth/sign-in"'+(!creating?' aria-current="page"':'')+'>Sign in</a><a href="/auth/sign-up"'+(creating?' aria-current="page"':'')+'>Sign up</a></nav>':''
  const heading=customer?(creating?'Create your account':'Welcome back'):'Sign in to Insights.'
  const description=customer?(creating?'One account for your Komplyint services.':'Sign in to your Komplyint account.'):'Private administration. Multifactor authentication required.'
  const googleForm=google?'<form class="google-form" method="post" action="'+path+'?provider=google"><button class="google-button" type="submit" aria-label="Continue with Google"><img src="/brand/google-continue.png" width="189" height="40" alt=""></button></form><div class="separator" aria-hidden="true"><span>or</span></div>':''
  return shell(toggle+'<h1 id="signin-title">'+heading+'</h1><p class="description">'+description+'</p>'+(failed?'<p role="alert" class="notice">Sign-in could not be completed. Check your account and try again.</p>':'')+'<div class="actions">'+googleForm+'<form method="post" action="'+path+'"><button class="primary" type="submit">'+(customer?(creating?'Create account securely':'Sign in securely'):'Continue securely')+'</button></form></div>'+(customer?'<p class="access-note">Creating an account is free. Cloud saving requires an active subscription.</p>':'<p class="access-note">Authorized administrators only.</p>')+'<div class="guest"><a class="back" href="https://www.komplyint.fi/">Continue without an account</a><p>Free tools never require sign-in.</p></div>')
}
export function renderAccount(email){
  return shell('<h1 id="signin-title">Your account</h1><p class="description">Signed in as</p><p class="account-email">'+escapeHtml(email)+'</p><div class="guest"><a class="back" href="https://www.komplyint.fi/">Explore free tools</a><p>Cloud workspaces require a subscription. No paid workspace access is granted by this account screen.</p></div><div class="actions"><form method="post" action="/auth/logout"><button class="primary" type="submit">Sign out</button></form></div>')
}
