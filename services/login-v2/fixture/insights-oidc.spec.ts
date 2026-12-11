// ID-002D actual Insights relying-party acceptance, synthetic TLS fixture only.
// Reuses the real Insights server/session library (never replaces its issuer,
// signature, state, nonce, PKCE, subject, email or MFA checks).
// Adapted from services/insights/tests/identity.browser.mjs and pinned
// upstream Login V2 acceptance user/TOTP/browser helpers.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { Authenticator } from "@otplib/core";
import { createDigest, createRandomBytes } from "@otplib/plugin-crypto";
import { keyDecoder, keyEncoder } from "@otplib/plugin-thirty-two";

const issuer="https://auth.komplyint.fi";
const admin="https://admin.komplyint.fi";
const pat=process.env.KOMP_FIXTURE_ADMIN_PAT;
const repo=process.env.KOMP_FIXTURE_REPO;
const gateway=process.env.KOMP_FIXTURE_GATEWAY;
if(process.env.GITHUB_ACTIONS!=="true" || process.env.RUNNER_ENVIRONMENT!=="github-hosted" ||
  process.env.KOMP_FIXTURE_MODE!=="oidc" || !pat || !repo || !gateway ||
  !process.env.NODE_EXTRA_CA_CERTS || !/^172\.(?:1[6-9]|2[0-9]|3[01])\.\d{1,3}\.\d{1,3}$/.test(gateway))
  throw Error("Isolated hosted TLS fixture required");
const totp=new Authenticator({createDigest,createRandomBytes,keyDecoder,keyEncoder});

async function onlyLocalDns() {
  for(const name of ["auth.komplyint.fi","admin.komplyint.fi"]) {
    const addresses=await lookup(name,{all:true});
    if(!addresses.length||addresses.some(a=>a.address!=="127.0.0.1"))
      throw Error("Fixture host is not exclusively loopback: "+name);
  }
}
async function request(path:string, method="GET", body?:unknown) {
  const u=new URL(path,issuer);
  if(u.origin!==issuer)throw Error("Nonfixture request refused");
  const res=await fetch(u,{method,redirect:"error",signal:AbortSignal.timeout(15000),
    headers:{authorization:"Bearer "+pat,"content-type":"application/json"},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(!res.ok)throw Error("Fixture API "+method+" "+u.pathname+" status "+res.status);
  return method==="DELETE"?undefined:await res.json();
}
type User={id:string;email:string;password:string;secret?:string;enrolledCode?:string};
async function user():Promise<User> {
  const email="fixture-"+randomUUID()+"@example.test", password="Komp!"+randomUUID();
  console.log("::add-mask::"+password);
  const added=await request("/v2/users/human","POST",{
    username:email,organization:{orgId:""},profile:{givenName:"Fixture",familyName:"User"},
    email:{email,isVerified:true},password:{password,changeRequired:false}
  });
  const id=added.userId;
  if(typeof id!=="string"||!/^\d+$/.test(id))throw Error("Invalid created user ID");
  await expect.poll(async()=>{try{await request("/v2/users/"+id);return true;}catch{return false;}},{timeout:30000}).toBe(true);
  return {id,email,password};
}
async function enroll(u:User) {
  const factor=await request("/v2/users/"+u.id+"/totp","POST",{});
  if(typeof factor.secret!=="string"||!factor.secret)throw Error("TOTP enrollment failed");
  u.secret=factor.secret;
  console.log("::add-mask::"+u.secret);
  u.enrolledCode=totp.generate(u.secret!);
  await request("/v2/users/"+u.id+"/totp/verify","POST",{code:u.enrolledCode});
}
async function signIn(browser:Browser, u:User, shouldAllow:boolean) {
  const context=await browser.newContext({locale:"en-US",viewport:{width:390,height:844},serviceWorkers:"block",ignoreHTTPSErrors:false});
  // The DNS rules are set on the browser itself as an independent guard.
  // Never send a fixture login to live Google or any other external service.
  await context.route("**/*",route=>{
    const origin=new URL(route.request().url()).origin;
    return origin===issuer||origin===admin?route.continue():route.abort();
  });
  const page=await context.newPage();
  try {
    expect((await page.goto(admin+"/admin/analytics"))?.status()).toBe(200);
    await expect(page.getByRole("heading",{name:"Sign in to Insights."})).toBeVisible();
    const flow=page.waitForResponse(r=>r.url()===admin+"/auth/login"&&r.request().method()==="POST");
    await page.getByRole("button",{name:"Continue securely"}).click();
    const response=await flow;
    expect(response.status()).toBe(303);
    const auth=new URL(response.headers().location);
    expect(auth.origin).toBe(issuer);
    expect(auth.pathname).toBe("/oauth/v2/authorize");
    expect(auth.searchParams.get("redirect_uri")).toBe(admin+"/auth/callback");
    expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
    expect(auth.searchParams.get("response_type")).toBe("code");
    expect(auth.searchParams.get("state")).toBeTruthy();
    expect(auth.searchParams.get("nonce")).toBeTruthy();
    expect(auth.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const username=page.getByTestId("username-text-input").first();
    await expect(username).toBeVisible({timeout:60000});
    expect(new URL(page.url()).origin).toBe(issuer);
    const logo=page.getByTestId("komplyint-brand").getByRole("img",{name:"Komplyint"});
    await expect(logo).toBeVisible();
    await expect.poll(()=>logo.evaluate((im:HTMLImageElement)=>im.complete&&im.naturalWidth>0)).toBe(true);
    await expect(page.getByTestId("register-button")).toHaveCount(0);
    await username.fill(u.email);
    await page.getByTestId("submit-button").first().click();
    const pw=page.getByTestId("password-text-input").first();
    await expect(pw).toBeVisible({timeout:30000});
    await pw.fill(u.password);
    const callback=page.waitForResponse(r=>{const x=new URL(r.url());return x.origin===admin&&x.pathname==="/auth/callback";},{timeout:120000});
    await page.getByTestId("submit-button").first().click();
    if(u.secret) {
      const input=page.getByTestId("code-text-input");
      await expect(input).toBeVisible({timeout:30000});
      await expect(logo).toBeVisible();
      const before=await context.request.get(admin+"/admin/analytics/data");
      expect(before.status()).toBe(404);
      // Avoid replaying an enrollment code or submitting at the end of a TOTP period.
      await expect.poll(()=>totp.generate(u.secret!)!==u.enrolledCode&&Date.now()%30000<23000,{timeout:45000,intervals:[500]}).toBe(true);
      await input.fill(totp.generate(u.secret));
      await page.getByTestId("submit-button").first().click();
    }
    const result=await callback;
    expect(result.status()).toBe(shouldAllow?303:403);
    if(shouldAllow) {
      await page.waitForURL(admin+"/admin/analytics",{timeout:30000});
      const data=await context.request.get(admin+"/admin/analytics/data");
      expect(data.status()).toBe(200);
      const cookie=(await context.cookies(admin)).find(c=>c.name==="__Host-komplyint_admin_session");
      expect(cookie).toBeTruthy();
      expect(cookie?.secure).toBe(true);
      expect(cookie?.httpOnly).toBe(true);
      expect(cookie?.sameSite).toBe("Lax");
      expect(cookie?.path).toBe("/");
      expect(cookie?.domain).toBe("admin.komplyint.fi");
      // Replay the actual already consumed code/state; must not authenticate
      // a fresh browser. No token, code or cookie values are printed.
      const fresh=await browser.newContext({ignoreHTTPSErrors:false});
      try{
        expect((await fresh.request.get(result.url(),{maxRedirects:0})).status()).toBe(403);
        expect((await fresh.request.get(admin+"/admin/analytics/data")).status()).toBe(404);
      }finally{await fresh.close();}
      await page.locator('form[action="/auth/logout"] button').click();
      await page.waitForURL(admin+"/auth/logged-out",{timeout:30000});
      expect((await context.request.get(admin+"/admin/analytics/data")).status()).toBe(404);
    }else{
      await expect(page.getByRole("alert")).toBeVisible();
      expect((await context.request.get(admin+"/admin/analytics/data")).status()).toBe(404);
      expect((await context.cookies(admin)).some(c=>c.name==="__Host-komplyint_admin_session"&&!!c.value)).toBe(false);
    }
  }finally{await context.close();}
}

test("actual Insights owner password-only denied, owner MFA accepted, outsider MFA denied, logout and replay",async()=>{
  test.setTimeout(360000);
  await onlyLocalDns();
  const meta=await (await fetch(issuer+"/.well-known/openid-configuration",{redirect:"error",signal:AbortSignal.timeout(10000)})).json();
  expect(meta.issuer).toBe(issuer);
  // Create the real code/PKCE application in the disposable provider only.
  const project=await request("/management/v1/projects","POST",{name:"Insights isolated acceptance "+randomUUID()});
  expect(project.id).toMatch(/^\d+$/);
  const application=await request("/management/v1/projects/"+project.id+"/apps/oidc","POST",{
    name:"Insights fixture",redirectUris:[admin+"/auth/callback"],
    postLogoutRedirectUris:[admin+"/auth/logged-out"],
    responseTypes:["OIDC_RESPONSE_TYPE_CODE"],grantTypes:["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
    appType:"OIDC_APP_TYPE_WEB",authMethodType:"OIDC_AUTH_METHOD_TYPE_NONE",
    version:"OIDC_VERSION_1_0",devMode:false
  });
  expect(typeof application.clientId).toBe("string");
  expect(application.clientId.length).toBeGreaterThan(0);
  expect(application.clientSecret||"").toBe("");
  const owner=await user(), outsider=await user();
  const {createInsightsServer}=await import(pathToFileURL(resolve(repo!,"services/insights/server.mjs")).href);
  const {openStore}=await import(pathToFileURL(resolve(repo!,"services/insights/store.mjs")).href);
  const store=openStore(":memory:","staging");
  const audit:string[]=[];
  // Production identity code remains unchanged, with the original canonical
  // issuer/origin constants. TLS and DNS point exclusively to the fixture.
  const app=createInsightsServer({store,grants:[],environment:"staging",adminOptions:{
    env:{KOMP_INSIGHTS_AUTH_MODE:"oidc",KOMP_INSIGHTS_OIDC_CLIENT_ID:application.clientId,
      KOMP_INSIGHTS_OWNER_SUBJECT:owner.id,KOMP_INSIGHTS_OWNER_EMAIL:owner.email},
    audit:(event:string)=>audit.push(event)
  }});
  await new Promise<void>((ok,fail)=>{app.once("error",fail);app.listen(18106,gateway,()=>ok());});
  const {chromium}=await import("@playwright/test");
  const browser=await chromium.launch({args:["--no-proxy-server","--host-resolver-rules=MAP auth.komplyint.fi 127.0.0.1, MAP admin.komplyint.fi 127.0.0.1, MAP * ~NOTFOUND"]});
  try {
    await signIn(browser,owner,false);
    await enroll(owner);
    await signIn(browser,owner,true);
    await enroll(outsider);
    await signIn(browser,outsider,false);
    expect(audit.filter(x=>x==="login_allowed")).toHaveLength(1);
    expect(audit).toContain("local_logout");
    expect(audit.filter(x=>x==="login_denied").length).toBeGreaterThanOrEqual(2);
  }finally{
    await browser.close();
    await new Promise<void>(r=>app.close(()=>r()));
    store.close();
    // Fresh database/volumes are destroyed by the fixture trap.
  }
});
