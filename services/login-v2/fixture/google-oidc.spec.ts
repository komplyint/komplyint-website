// ID-003B: actual native Google provider initiation, no real Google account.
// Reuses the exact qualified Login V2, real ZITADEL API and account server.
// The browser stops BEFORE the first request to Google; no fabricated Google
// tokens, no Google credentials or callback success claimed.
import {expect,test,type Browser,type BrowserContext,type Page} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {lookup} from "node:dns/promises";
import type {Server} from "node:http";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
const issuer="https://auth.komplyint.fi",account="https://account.komplyint.fi",admin="https://admin.komplyint.fi";
const googleOrigin="https://accounts.google.com";
const pat=process.env.KOMP_FIXTURE_ADMIN_PAT,repo=process.env.KOMP_FIXTURE_REPO,gateway=process.env.KOMP_FIXTURE_GATEWAY;
if(process.env.GITHUB_ACTIONS!=="true"||process.env.RUNNER_ENVIRONMENT!=="github-hosted"||
   process.env.KOMP_FIXTURE_MODE!=="google"||!pat||!repo||!gateway||
   !process.env.NODE_EXTRA_CA_CERTS||!/^172\.(?:1[6-9]|2[0-9]|3[01])\.\d{1,3}\.\d{1,3}$/.test(gateway))
  throw Error("Isolated hosted Google initiation fixture required");
const mask=(value:string)=>console.log("::add-mask::"+value);
async function request(path:string,method="GET",body?:unknown,org?:string){
  const u=new URL(path,issuer);
  if(u.origin!==issuer)throw Error("Nonfixture request refused");
  const res=await fetch(u,{method,redirect:"error",signal:AbortSignal.timeout(15000),headers:{
    authorization:"Bearer "+pat,"content-type":"application/json",...(org?{"x-zitadel-orgid":org}:{})
  },...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(!res.ok)throw Error("Fixture API "+method+" "+u.pathname+" status "+res.status);
  return await res.json();
}
async function listen(s:Server){
  await new Promise<void>((ok,fail)=>{s.once("error",fail);s.listen(18106,gateway,()=>ok());});
}
async function stop(s:Server){await new Promise<void>((ok,fail)=>s.close(e=>e?fail(e):ok()));}
async function noAccount(c:BrowserContext){
  const r=await c.request.get(account+"/account",{maxRedirects:0});
  expect(r.status()).toBe(303);expect(r.headers().location).toBe("/auth/sign-in");
  expect((await c.cookies(account)).some(x=>x.name==="__Host-komplyint_account_session"&&!!x.value)).toBe(false);
  expect((await c.cookies(admin)).some(x=>x.name==="__Host-komplyint_admin_session"&&!!x.value)).toBe(false);
}
async function context(browser:Browser,viewport={width:390,height:844},colorScheme:"dark"|"light"="dark"){
  const c=await browser.newContext({locale:"en-US",viewport,colorScheme,serviceWorkers:"block",ignoreHTTPSErrors:false});
  let captured:URL|undefined,blocked=0,localResponses=0;
  const observe=(value:string|undefined,base:string)=>{
    if(!value)return;
    try{
      // Next server actions may return x-action-redirect with ;push/;replace.
      const u=new URL(value.replace(/;(?:push|replace)$/,""),base);
      if(u.origin===googleOrigin)captured=u;
    }catch{}
  };
  c.on("response",response=>{
    const u=new URL(response.url());
    if(u.origin!==issuer&&u.origin!==account)return;
    localResponses++;
    const headers=response.headers();
    observe(headers.location,u.origin);
    observe(headers["x-action-redirect"],u.origin);
    // Only statuses and a fixed route category; never full auth URLs.
    if(response.request().isNavigationRequest())console.log("Google fixture local navigation "+(u.origin===issuer?"issuer":"account")+" status "+response.status());
  });
  await c.route("**/*",route=>{
    const u=new URL(route.request().url());
    if(u.origin===issuer||u.origin===account)return route.continue();
    if(u.origin===googleOrigin&&route.request().isNavigationRequest()){
      captured=u;blocked++;
    }
    // Never submit the synthetic authorization request to Google.
    return route.abort();
  });
  return {c,async googleAuthorization(clientId:string){
    // Chromium DNS independently refuses every external host. A browser route
    // handler may not be invoked for redirects after the first request, so use
    // the local response Location as the primary evidence when available.
    await expect.poll(()=>!!captured,{timeout:60000,message:"No Google destination from local redirect; inspect sanitized navigation status"}).toBe(true);
    if(!captured)throw Error("Google redirect missing");
    // Assert only individual safe properties. Do not print authorization URLs,
    // state, challenge or token values.
    expect(captured.origin).toBe(googleOrigin);
    expect(/^\/o\/oauth2\/(?:v2\/)?auth$/.test(captured.pathname)).toBe(true);
    expect(captured.searchParams.get("client_id")).toBe(clientId);
    expect(captured.searchParams.get("redirect_uri")).toBe(issuer+"/idps/callback");
    expect(captured.searchParams.get("response_type")).toBe("code");
    expect(captured.searchParams.get("prompt")).toBe("select_account");
    expect(captured.searchParams.get("code_challenge_method")).toBe("S256");
    expect(/^[A-Za-z0-9_-]{43}$/.test(captured.searchParams.get("code_challenge")||"")).toBe(true);
    expect(!!captured.searchParams.get("state")).toBe(true);
    const scopes=captured.searchParams.get("scope")?.split(" ")||[];
    expect(scopes).toContain("openid");expect(scopes).toContain("email");expect(scopes).toContain("profile");
    expect(localResponses).toBeGreaterThan(0);
    expect(blocked).toBeLessThanOrEqual(1);
  }};
}
async function entry(page:Page,signup:boolean){
  expect((await page.goto(account+(signup?"/auth/sign-up":"/auth/sign-in")))?.status()).toBe(200);
  await expect(page.getByRole("heading",{name:signup?"Create your account":"Welcome back"})).toBeVisible();
}
async function start(page:Page,org:string,domain:string,googleId:string,signup:boolean,direct:boolean){
  const endpoint=account+(signup?"/auth/signup":"/auth/login")+(direct?"?provider=google":"");
  const pending=page.waitForResponse(r=>r.url()===endpoint&&r.request().method()==="POST");
  await page.getByRole("button",{name:direct?"Continue with Google":signup?"Create account securely":"Sign in securely",exact:true}).click();
  const response=await pending;
  expect(response.status()).toBe(303);
  const u=new URL(response.headers().location);
  expect(u.origin).toBe(issuer);expect(u.pathname).toBe("/oauth/v2/authorize");
  expect(u.searchParams.get("prompt")).toBe(signup?"create":"login");
  expect(u.searchParams.get("redirect_uri")).toBe(account+"/auth/callback");
  expect(u.searchParams.get("code_challenge_method")).toBe("S256");
  expect(!!u.searchParams.get("state")).toBe(true);
  expect(!!u.searchParams.get("nonce")).toBe(true);
  const scopes=u.searchParams.get("scope")?.split(" ")||[];
  expect(scopes).toContain("urn:zitadel:iam:org:id:"+org);
  expect(scopes).toContain("urn:zitadel:iam:org:domain:primary:"+domain);
  expect(scopes.includes("urn:zitadel:iam:org:idp:id:"+googleId)).toBe(direct);
  return {state:u.searchParams.get("state")!,authorize:u.href};
}
async function verifyArt(page:Page,native=false){
  const button=page.getByRole("button",{name:"Continue with Google",exact:true});
  await expect(button).toHaveCount(1);await expect(button).toBeVisible();
  const image=button.locator("img");
  await expect(image).toHaveCount(1);
  await expect.poll(()=>image.evaluate((im:HTMLImageElement)=>im.complete&&im.naturalWidth>0&&im.naturalHeight>0)).toBe(true);
  const src=await image.getAttribute("src");
  expect(src?.endsWith(native?"/komplyint/google-continue.png":"/brand/google-continue.png")).toBe(true);
  const geometry=await page.evaluate(()=>({w:innerWidth,h:innerHeight,sw:document.documentElement.scrollWidth,sh:document.documentElement.scrollHeight}));
  expect(geometry.sw).toBeLessThanOrEqual(geometry.w+1);
  console.log("Google "+(native?"provider":"account")+" geometry "+JSON.stringify(geometry));
  return button;
}
async function canceled(c:BrowserContext,state:string){
  const url=account+"/auth/callback?"+new URLSearchParams({error:"access_denied",state});
  expect((await c.request.get(url,{maxRedirects:0})).status()).toBe(403);
  await noAccount(c);
  expect((await c.request.get(url,{maxRedirects:0})).status()).toBe(403);
}

test("actual customer Google provider policy, one branded action, exact PKCE redirect and canceled flow",async()=>{
  test.setTimeout(360000);
  for(const name of ["auth.komplyint.fi","account.komplyint.fi","admin.komplyint.fi"]){
    const addresses=await lookup(name,{all:true});
    if(!addresses.length||addresses.some(a=>a.address!=="127.0.0.1"))throw Error("Nonloopback fixture DNS");
  }
  const defaults=await request("/v2/organizations/_search","POST",{queries:[{defaultQuery:{}}]});
  expect(defaults.result).toHaveLength(1);
  const adminOrg=defaults.result[0].id;
  const org=(await request("/v2/organizations","POST",{name:"google-customers-"+randomUUID()})).organizationId;
  expect(org).toMatch(/^\d+$/);expect(org).not.toBe(adminOrg);
  await expect.poll(async()=>{try{return (await request("/management/v1/orgs/me","GET",undefined,org)).org.id===org;}catch{return false;}},{timeout:30000}).toBe(true);
  // Random, nonworking Google OAuth client ID and secret. Provider's public
  // discovery metadata may be fetched by ZITADEL; no Google account involved.
  const clientId="fixture-"+randomUUID()+".apps.googleusercontent.com",secret="Fixture-"+randomUUID();
  mask(secret);
  const provider=await request("/management/v1/idps/google","POST",{
    name:"Google",clientId,clientSecret:secret,scopes:["openid","profile","email"],
    providerOptions:{isLinkingAllowed:true,isCreationAllowed:true,isAutoCreation:false,isAutoUpdate:false,autoLinking:"AUTO_LINKING_OPTION_UNSPECIFIED"}
  },org);
  const googleId=provider.id;expect(googleId).toMatch(/^\d+$/);
  await request("/management/v1/policies/login","POST",{
    allowUsernamePassword:true,allowRegister:true,allowExternalIdp:true,forceMfa:false,
    passwordlessType:"PASSWORDLESS_TYPE_NOT_ALLOWED",hidePasswordReset:false,ignoreUnknownUsernames:true,
    disableLoginWithPhone:true,disableLoginWithEmail:false,passwordCheckLifetime:"3600s",
    externalLoginCheckLifetime:"3600s",mfaInitSkipLifetime:"3600s",secondFactorCheckLifetime:"3600s",multiFactorCheckLifetime:"3600s",
    idps:[{idpId:googleId,ownerType:"IDP_OWNER_TYPE_ORG"}]
  },org);
  const {verifyCustomerGoogle}=await import(pathToFileURL(resolve(repo!,"services/insights/google-provider-gate.mjs")).href);
  let ready:any;
  await expect.poll(async()=>{
    try{ready=await verifyCustomerGoogle({customerOrg:org,adminOrg,googleId,token:pat});return ready.status;}
    catch(e:any){return /^[A-Z_0-9]{1,120}$/.test(e?.message||"")?e.message:"READINESS_FAILED";}
  },{timeout:45000,intervals:[500,1000,2000]}).toBe("METADATA_READY");
  expect(ready.liveGoogleAuthentication).toBe("NOT_VERIFIED");
  const domain=ready.primaryDomain;
  const createApp=async(name:string,origin:string,owner:string)=>{
    const project=await request("/management/v1/projects","POST",{name:name+" "+randomUUID()},owner);
    const a=await request("/management/v1/projects/"+project.id+"/apps/oidc","POST",{
      name,redirectUris:[origin+"/auth/callback"],postLogoutRedirectUris:[origin+"/auth/logged-out"],
      responseTypes:["OIDC_RESPONSE_TYPE_CODE"],grantTypes:["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
      appType:"OIDC_APP_TYPE_WEB",authMethodType:"OIDC_AUTH_METHOD_TYPE_NONE",version:"OIDC_VERSION_1_0",devMode:false
    },owner);
    expect(a.clientId).toBeTruthy();expect(a.clientSecret||"").toBe("");return a.clientId;
  };
  const customerClient=await createApp("Customer Google fixture",account,org),adminClient=await createApp("Admin Google fixture",admin,adminOrg);
  expect(customerClient).not.toBe(adminClient);
  const {createAccountServer}=await import(pathToFileURL(resolve(repo!,"services/insights/account-server.mjs")).href);
  const env={KOMP_ACCOUNT_ENABLED:"1",KOMP_ACCOUNT_REGISTRATION_ENABLED:"1",
    KOMP_ACCOUNT_OIDC_CLIENT_ID:customerClient,KOMP_ACCOUNT_ORG_ID:org,KOMP_ACCOUNT_ORG_DOMAIN:domain,
    KOMP_ACCOUNT_ADMIN_CLIENT_ID:adminClient,KOMP_ACCOUNT_ADMIN_ORG_ID:adminOrg,KOMP_ACCOUNT_GOOGLE_IDP_ID:googleId};
  let app:Server|undefined,browser:Browser|undefined;
  try{
    app=createAccountServer({env,audit:()=>{}});await listen(app!);
    const {chromium}=await import("@playwright/test");
    browser=await chromium.launch({args:["--no-proxy-server","--host-resolver-rules=MAP auth.komplyint.fi 127.0.0.1, MAP account.komplyint.fi 127.0.0.1, MAP admin.komplyint.fi 127.0.0.1, MAP * ~NOTFOUND"]});
    const disabled=await context(browser);
    try{
      const p=await disabled.c.newPage();await entry(p,true);
      await expect(p.getByRole("button",{name:"Continue with Google"})).toHaveCount(0);
      expect((await disabled.c.request.post(account+"/auth/signup?provider=google",{headers:{origin:account},maxRedirects:0})).status()).toBe(404);
      await noAccount(disabled.c);
    }finally{await disabled.c.close();}
    await stop(app!);app=undefined;
    app=createAccountServer({env:{...env,KOMP_ACCOUNT_GOOGLE_ENABLED:"1"},audit:()=>{}});await listen(app!);
    // Actual RP direct Google sign-in and signup, plus native provider
    // form actions in both modes. External authorization is intercepted.
    for(const signup of [false,true])for(const direct of [true,false]){
      const fixture=await context(browser,direct?{width:390,height:844}:{width:1440,height:900},signup?"light":"dark");
      try{
        const p=await fixture.c.newPage();await entry(p,signup);await verifyArt(p);
        const {state}=await start(p,org,domain,googleId,signup,direct);
        if(!direct){
          const logo=p.getByTestId("komplyint-brand").getByRole("img",{name:"Komplyint"});
          await expect(logo).toBeVisible({timeout:60000});
          const button=await verifyArt(p,true);
          await expect(button.locator("xpath=ancestor::form").locator('input[name="id"]')).toHaveValue(googleId);
          await button.click();
        }
        await fixture.googleAuthorization(clientId);
        await canceled(fixture.c,state);
      }finally{await fixture.c.close();}
    }
    const negative=await context(browser);
    try{
      const p=await negative.c.newPage();await p.goto(issuer+"/ui/v2/login/register?organization="+adminOrg);
      await expect(p.getByRole("heading",{name:"Registration disabled"})).toBeVisible({timeout:60000});
      await expect(p.getByRole("button",{name:"Continue with Google"})).toHaveCount(0);
      await noAccount(negative.c);
      expect((await negative.c.request.get(account+"/admin/analytics",{maxRedirects:0})).status()).toBe(404);
    }finally{await negative.c.close();}
    console.log("PASS: real Google initiation, dedicated org, one action, callback and canceled flow. Live Google authentication NOT VERIFIED.");
  }finally{if(browser)await browser.close();if(app)await stop(app);}
});
