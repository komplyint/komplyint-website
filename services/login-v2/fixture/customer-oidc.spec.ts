// ID-003A: actual customer registration/verification/password recovery.
// Adapted from the exact licensed upstream register.ts, register-screen.ts,
// email-verify.ts, password-screen.ts, sink/main.go, setup.sh and our
// insights-oidc.spec.ts. Never run against a live issuer or send actual mail.
import {expect, test, type Browser, type BrowserContext, type Page} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {lookup} from "node:dns/promises";
import {createServer, type Server} from "node:http";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";

const issuer="https://auth.komplyint.fi";
const account="https://account.komplyint.fi";
const admin="https://admin.komplyint.fi";
const pat=process.env.KOMP_FIXTURE_ADMIN_PAT;
const repo=process.env.KOMP_FIXTURE_REPO;
const gateway=process.env.KOMP_FIXTURE_GATEWAY;
if(process.env.GITHUB_ACTIONS!=="true"||process.env.RUNNER_ENVIRONMENT!=="github-hosted"||
   process.env.KOMP_FIXTURE_MODE!=="customer"||!pat||!repo||!gateway||
   !process.env.NODE_EXTRA_CA_CERTS||!/^172\.(?:1[6-9]|2[0-9]|3[01])\.\d{1,3}\.\d{1,3}$/.test(gateway))
  throw Error("Isolated hosted customer TLS fixture required");
const mask=(value:string)=>console.log("::add-mask::"+value);
async function request(path:string,method="GET",body?:unknown,org?:string) {
  const u=new URL(path,issuer);
  if(u.origin!==issuer)throw Error("Nonfixture request refused");
  const res=await fetch(u,{method,redirect:"error",signal:AbortSignal.timeout(15000),
    headers:{authorization:"Bearer "+pat,"content-type":"application/json",...(org?{"x-zitadel-orgid":org}:{})},
    ...(body===undefined?{}:{body:JSON.stringify(body)})});
  if(!res.ok)throw Error("Fixture API "+method+" "+u.pathname+" status "+res.status);
  return await res.json();
}
async function listen(s:Server,port:number) {
  await new Promise<void>((ok,fail)=>{s.once("error",fail);s.listen(port,gateway,()=>ok());});
}
async function stop(s:Server) {
  await new Promise<void>((ok,fail)=>s.close(e=>e?fail(e):ok()));
}
type Mail={code:string;serial:number};
function notificationSink(email:string) {
  // Protocol adapted from the upstream acceptance sink. Store only a code
  // for this random .test recipient, never log notification bodies.
  let current:Mail|undefined,serial=0;
  const server=createServer({requestTimeout:10000,headersTimeout:5000},async(req,res)=>{
    const reject=(status:number)=>{res.statusCode=status;res.end();};
    if(req.method!=="POST"||req.url!=="/email")return reject(404);
    try {
      const chunks:Buffer[]=[];let size=0;
      for await(const data of req){const b=Buffer.from(data);size+=b.length;if(size>65536)return reject(413);chunks.push(b);}
      const payload=JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const code=payload?.args?.code;
      if(payload?.contextInfo?.recipientEmailAddress!==email||typeof code!=="string"||!/^[A-Za-z0-9._~+\/=\-]{1,256}$/.test(code))return reject(400);
      mask(code);
      current={code,serial:++serial};
      res.statusCode=200;res.end("Email!\n");
    }catch{return reject(400);}
  });
  return {server,async next(after=0){
    await expect.poll(()=>current?.serial??0,{timeout:60000,intervals:[500,1000,2000]}).toBeGreaterThan(after);
    if(!current)throw Error("No fixture mail");
    return current;
  }};
}
async function context(browser:Browser,viewport={width:390,height:844},colorScheme:"dark"|"light"="dark") {
  const c=await browser.newContext({locale:"en-US",viewport,colorScheme,serviceWorkers:"block",ignoreHTTPSErrors:false});
  await c.route("**/*",route=>[issuer,account].includes(new URL(route.request().url()).origin)?route.continue():route.abort());
  return c;
}
async function noAccount(c:BrowserContext) {
  const result=await c.request.get(account+"/account",{maxRedirects:0});
  expect(result.status()).toBe(303);
  expect(result.headers().location).toBe("/auth/sign-in");
  expect((await c.cookies(account)).some(x=>x.name==="__Host-komplyint_account_session"&&!!x.value)).toBe(false);
}
async function branded(page:Page) {
  const logo=page.getByTestId("komplyint-brand").getByRole("img",{name:"Komplyint"});
  await expect(logo).toBeVisible({timeout:60000});
  await expect.poll(()=>logo.evaluate((im:HTMLImageElement)=>im.complete&&im.naturalWidth>0)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
}
async function start(page:Page,org:string,signup=false) {
  const path=signup?"/auth/sign-up":"/auth/sign-in";
  expect((await page.goto(account+path))?.status()).toBe(200);
  await expect(page.getByRole("heading",{name:signup?"Create your account":"Welcome back"})).toBeVisible();
  await expect(page.getByRole("button",{name:"Continue with Google"})).toHaveCount(0);
  const post=page.waitForResponse(r=>r.url()===account+(signup?"/auth/signup":"/auth/login")&&r.request().method()==="POST");
  await page.getByRole("button",{name:signup?"Create account securely":"Sign in securely"}).click();
  const response=await post;
  expect(response.status()).toBe(303);
  const auth=new URL(response.headers().location);
  expect(auth.origin).toBe(issuer);
  expect(auth.pathname).toBe("/oauth/v2/authorize");
  expect(auth.searchParams.get("prompt")).toBe(signup?"create":"login");
  expect(auth.searchParams.get("redirect_uri")).toBe(account+"/auth/callback");
  expect(auth.searchParams.get("scope")?.split(" ")).toContain("urn:zitadel:iam:org:id:"+org);
  expect(auth.searchParams.get("code_challenge_method")).toBe("S256");
  expect(auth.searchParams.get("state")).toBeTruthy();
  expect(auth.searchParams.get("nonce")).toBeTruthy();
  expect(auth.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  if(signup)await expect(page.getByTestId("firstname-text-input")).toBeVisible({timeout:60000});
  else await expect(page.getByTestId("username-text-input").first()).toBeVisible({timeout:60000});
  expect(new URL(page.url()).origin).toBe(issuer);
  await branded(page);
  expect(new URL(page.url()).searchParams.get("organization")).toBe(org);
}
async function accountAccepted(c:BrowserContext,page:Page,email:string) {
  await page.waitForURL(account+"/account",{timeout:60000});
  await expect(page.getByRole("heading",{name:"Your account"})).toBeVisible();
  await expect(page.getByText(email,{exact:true})).toBeVisible();
  await expect(page.getByText(/Cloud workspaces require a subscription/)).toBeVisible();
  // Neither authentication nor a direct URL grants admin or paid storage.
  expect((await c.request.get(account+"/admin/analytics",{maxRedirects:0})).status()).toBe(404);
  expect((await c.request.get(account+"/workspace",{maxRedirects:0})).status()).toBe(404);
  const cookie=(await c.cookies(account)).find(x=>x.name==="__Host-komplyint_account_session");
  expect(cookie?.secure).toBe(true);expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.domain).toBe("account.komplyint.fi");expect(cookie?.path).toBe("/");
  expect(cookie?.sameSite).toBe("Lax");
  expect((await c.cookies(admin)).some(x=>x.name==="__Host-komplyint_admin_session")).toBe(false);
}
async function nameAndPassword(page:Page,email:string,password?:string) {
  await page.getByTestId("username-text-input").first().fill(email);
  await page.getByTestId("submit-button").first().click();
  const field=page.getByTestId("password-text-input").first();
  await expect(field).toBeVisible({timeout:30000});
  if(password!==undefined){await field.fill(password);await page.getByTestId("submit-button").first().click();}
}
async function logout(c:BrowserContext,page:Page) {
  await page.getByRole("button",{name:"Sign out"}).click();
  await page.waitForURL(account+"/auth/logged-out",{timeout:30000});
  await noAccount(c);
}
async function login(browser:Browser,org:string,email:string,password:string,allow:boolean) {
  const c=await context(browser);
  try{
    const p=await c.newPage();await start(p,org);
    await nameAndPassword(p,email,password);
    if(allow){await accountAccepted(c,p,email);await logout(c,p);}
    else {await expect(p.getByTestId("error").or(p.getByRole("alert")).first()).toBeVisible({timeout:30000});await noAccount(c);}
  }finally{await c.close();}
}

test("actual customer signup, email ownership, password reset and separate unpaid account",async()=>{
  test.setTimeout(360000);
  for(const name of ["auth.komplyint.fi","account.komplyint.fi","admin.komplyint.fi"]){
    const addresses=await lookup(name,{all:true});
    if(!addresses.length||addresses.some(a=>a.address!=="127.0.0.1"))throw Error("Nonloopback fixture DNS");
  }
  const email="fixture-"+randomUUID()+"@example.test",password="Komp!9"+randomUUID(),replacement="New!9"+randomUUID();
  mask(password);mask(replacement);
  const sink=notificationSink(email);
  await listen(sink.server,18108);
  let app:Server|undefined,browser:Browser|undefined;
  try {
    const defaults=await request("/v2/organizations/_search","POST",{queries:[{defaultQuery:{}}]});
    expect(defaults.result).toHaveLength(1);
    const adminOrg=defaults.result[0].id;
    const created=await request("/v2/organizations","POST",{name:"komp-customers-"+randomUUID()});
    const org=created.organizationId;
    expect(typeof org).toBe("string");expect(org).toMatch(/^\d+$/);expect(org).not.toBe(adminOrg);
    await expect.poll(async()=>{try{const a=await request("/v2/organizations/_search","POST",{});return a.result.some((o:any)=>o.id===org);}catch{return false;}},{timeout:30000}).toBe(true);
    // Keep instance/admin registration off. Enable local registration only
    // inside this disposable customer organization, not the administrator org.
    await request("/management/v1/policies/login","POST",{
      allowUsernamePassword:true,allowRegister:true,allowExternalIdp:false,forceMfa:false,
      passwordlessType:"PASSWORDLESS_TYPE_NOT_ALLOWED",hidePasswordReset:false,
      ignoreUnknownUsernames:true,disableLoginWithPhone:true,disableLoginWithEmail:false,
      passwordCheckLifetime:"3600s",externalLoginCheckLifetime:"3600s",
      mfaInitSkipLifetime:"3600s",secondFactorCheckLifetime:"3600s",multiFactorCheckLifetime:"3600s"
    },org);
    await expect.poll(async()=>{try{return (await request("/management/v1/policies/login","GET",undefined,org)).policy?.allowRegister;}catch{return false;}},{timeout:30000}).toBe(true);
    expect((await request("/management/v1/policies/login","GET",undefined,adminOrg)).policy?.allowRegister||false).toBe(false);
    const provider=await request("/admin/v1/email/http","POST",{endpoint:"http://host.docker.internal:18108/email",description:"CI only notification sink"});
    expect(provider.id).toBeTruthy();
    await request("/admin/v1/email/"+provider.id+"/_activate","POST",{});
    const createApp=async(name:string,origin:string,owner:string)=>{
      const project=await request("/management/v1/projects","POST",{name:name+" "+randomUUID()},owner);
      const application=await request("/management/v1/projects/"+project.id+"/apps/oidc","POST",{
        name,redirectUris:[origin+"/auth/callback"],postLogoutRedirectUris:[origin+"/auth/logged-out"],
        responseTypes:["OIDC_RESPONSE_TYPE_CODE"],grantTypes:["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
        appType:"OIDC_APP_TYPE_WEB",authMethodType:"OIDC_AUTH_METHOD_TYPE_NONE",version:"OIDC_VERSION_1_0",devMode:false
      },owner);
      expect(application.clientId).toBeTruthy();expect(application.clientSecret||"").toBe("");
      return application.clientId;
    };
    const customerClient=await createApp("Customer fixture",account,org);
    const adminClient=await createApp("Admin fixture",admin,adminOrg);
    expect(customerClient).not.toBe(adminClient);
    const {createAccountServer}=await import(pathToFileURL(resolve(repo!,"services/insights/account-server.mjs")).href);
    const audit:string[]=[];
    app=createAccountServer({env:{
      KOMP_ACCOUNT_ENABLED:"1",KOMP_ACCOUNT_REGISTRATION_ENABLED:"1",
      KOMP_ACCOUNT_OIDC_CLIENT_ID:customerClient,KOMP_ACCOUNT_ORG_ID:org,
      KOMP_ACCOUNT_ADMIN_CLIENT_ID:adminClient,KOMP_ACCOUNT_ADMIN_ORG_ID:adminOrg
    },audit:(event:string)=>audit.push(event)});
    await listen(app!,18106);
    const {chromium}=await import("@playwright/test");
    browser=await chromium.launch({args:["--no-proxy-server","--host-resolver-rules=MAP auth.komplyint.fi 127.0.0.1, MAP account.komplyint.fi 127.0.0.1, MAP admin.komplyint.fi 127.0.0.1, MAP * ~NOTFOUND"]});
    // Real admin registration page remains closed even though a customer
    // organization permits it.
    const negative=await context(browser);
    try{
      const p=await negative.newPage();
      await p.goto(issuer+"/ui/v2/login/register?organization="+adminOrg);
      await expect(p.getByRole("heading",{name:"Registration disabled"})).toBeVisible({timeout:60000});
      await expect(p.getByTestId("firstname-text-input")).toHaveCount(0);
      await noAccount(negative);
    }finally{await negative.close();}
    // Exercise actual RP registration entry at normal and small sizes; report
    // measured layout rather than claiming broad accessibility conformance.
    for(const viewport of [{width:1440,height:900},{width:1280,height:720},{width:1024,height:768},{width:390,height:844},{width:320,height:568}]){
      for(const colorScheme of ["dark","light"] as const){
        const c=await context(browser,viewport,colorScheme);
        try{
          const p=await c.newPage();await p.goto(account+"/auth/sign-up");
          await expect(p.getByRole("button",{name:"Create account securely"})).toBeVisible();
          const measured=await p.evaluate(()=>({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,scrollHeight:document.documentElement.scrollHeight}));
          expect(measured.scrollWidth).toBeLessThanOrEqual(measured.width+1);
          console.log("Customer entry "+colorScheme+" "+JSON.stringify(measured));
        }finally{await c.close();}
      }
    }
    const registration=await context(browser);
    let verification:Mail;
    try{
      const page=await registration.newPage();
      await start(page,org,true);
      await page.getByTestId("firstname-text-input").fill("Customer");
      await page.getByTestId("lastname-text-input").fill("Fixture");
      await page.getByTestId("email-text-input").fill(email);
      await page.getByTestId("submit-button").click();
      await expect(page.getByTestId("password-text-input")).toBeVisible({timeout:30000});
      await branded(page);
      await page.getByTestId("password-text-input").fill(password);
      await page.getByTestId("password-confirm-text-input").fill(password);
      await page.getByTestId("submit-button").click();
      const code=page.getByTestId("code-text-input");
      await expect(code).toBeVisible({timeout:60000});
      await branded(page);
      await noAccount(registration);
      verification=await sink.next();
      await code.fill("invalid-fixture-code");
      await page.getByTestId("submit-button").click();
      await expect(page.getByTestId("error")).toBeVisible();
      await noAccount(registration);
      await code.fill(verification.code);
      const cb=page.waitForResponse(r=>new URL(r.url()).origin===account&&new URL(r.url()).pathname==="/auth/callback",{timeout:60000});
      await page.getByTestId("submit-button").click();
      const callback=await cb;
      expect(callback.status()).toBe(303);
      await accountAccepted(registration,page,email);
      const replay=await context(browser);
      try{expect((await replay.request.get(callback.url(),{maxRedirects:0})).status()).toBe(403);await noAccount(replay);}
      finally{await replay.close();}
      await logout(registration,page);
    }finally{await registration.close();}
    await login(browser,org,email,password,true);
    const recovery=await context(browser);
    try{
      const page=await recovery.newPage();
      await start(page,org);
      await nameAndPassword(page,email);
      await page.getByTestId("reset-button").click();
      await expect(page.getByTestId("password-set-text-input")).toBeVisible({timeout:60000});
      const reset=await sink.next(verification!.serial);
      await page.getByTestId("code-text-input").fill(reset.code);
      await page.getByTestId("password-set-text-input").fill(replacement);
      await page.getByTestId("password-set-confirm-text-input").fill(replacement);
      const submit=page.getByTestId("submit-button");
      await expect(submit).toBeEnabled();
      // Wait until the reset form has left its actual page, then prove the
      // changed credential independently. No assumed reset success redirect.
      await submit.click();
      await expect(page.getByTestId("password-set-text-input")).toHaveCount(0,{timeout:60000});
    }finally{await recovery.close();}
    await login(browser,org,email,password,false);
    await login(browser,org,email,replacement,true);
    // A real, verified account from the administrator organization cannot
    // become a customer solely because it can authenticate at this issuer.
    const outsider="outsider-"+randomUUID()+"@example.test",outsidePassword="Outside!9"+randomUUID();
    mask(outsidePassword);
    const outside=await request("/v2/users/human","POST",{username:outsider,organization:{orgId:adminOrg},profile:{givenName:"Other",familyName:"Organization"},email:{email:outsider,isVerified:true},password:{password:outsidePassword,changeRequired:false}});
    expect(outside.userId).toBeTruthy();
    await expect.poll(async()=>{try{await request("/v2/users/"+outside.userId);return true;}catch{return false;}},{timeout:30000}).toBe(true);
    await login(browser,org,outsider,outsidePassword,false);
    expect(audit.filter(x=>x==="login_allowed").length).toBeGreaterThanOrEqual(3);
    expect(audit).toContain("local_logout");
    expect(audit).toContain("login_denied");
  }finally{
    if(browser)await browser.close();
    if(app)await stop(app);
    await stop(sink.server);
  }
});
