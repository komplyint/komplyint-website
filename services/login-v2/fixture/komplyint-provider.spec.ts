// Adapted from pinned upstream compose/tests/smoke.spec.ts and
// apps/login/acceptance/tests/{username-password-totp.spec.ts,zitadel.ts,code-screen.ts}.
// MIT Login UI, upstream license retained. Synthetic CI only. No live credentials.
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Authenticator } from "@otplib/core";
import { createDigest, createRandomBytes } from "@otplib/plugin-crypto";
import { keyDecoder, keyEncoder } from "@otplib/plugin-thirty-two";

const base = "http://localhost:8888";
const loginPath = "/ui/v2/login/loginname";
const adminToken = process.env.KOMP_FIXTURE_ADMIN_PAT;
const adminPassword = process.env.SMOKE_TEST_ADMIN_PASSWORD;
if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
    !adminToken || !adminPassword) throw Error("Synthetic hosted CI fixture only");
const totp = new Authenticator({createDigest, createRandomBytes, keyDecoder, keyEncoder});
const send = async (path: string, method: string, body?: unknown) => {
  const url = new URL(path, base);
  if (url.origin !== base) throw Error("Non-fixture URL refused");
  const res = await fetch(url, {
    method, redirect: "error", headers: {
      authorization: "Bearer " + adminToken, "content-type": "application/json",
    }, ...(body === undefined ? {} : {body:JSON.stringify(body)}),
  });
  if (!res.ok) throw Error(method + " " + path.split("/").slice(0,4).join("/") + " returned " + res.status);
  return method === "DELETE" ? undefined : await res.json();
};
async function branded(page: Page) {
  const logo = page.getByTestId("komplyint-brand").getByRole("img", {name:"Komplyint"});
  await expect(logo).toBeVisible();
  await expect.poll(() => logo.evaluate((im: HTMLImageElement) => im.complete && im.naturalWidth > 0)).toBe(true);
  await expect(page.getByTestId("register-button")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
}
async function nameAndPassword(page: Page, name: string, pw: string) {
  await page.goto(base+loginPath);
  await expect(page.getByTestId("username-text-input").first()).toBeVisible({timeout:120_000});
  await branded(page);
  await page.getByTestId("username-text-input").first().fill(name);
  await page.getByTestId("submit-button").first().click();
  await expect(page.getByTestId("password-text-input").first()).toBeVisible({timeout:30_000});
  await branded(page);
  await page.getByTestId("password-text-input").first().fill(pw);
  await page.getByTestId("submit-button").first().click();
}

test("actual synthetic administrator password login, branded mobile and desktop, registration denied", async ({browser}) => {
  test.setTimeout(240_000);
  for (const viewport of [{width:1440,height:900},{width:320,height:740}]) {
    const context=await browser.newContext({viewport,locale:"en-US"});
    try {
      const page=await context.newPage();
      await page.goto(base+"/ui/v2/login/register");
      await expect(page.getByRole("heading",{name:"Registration disabled"})).toBeVisible({timeout:120_000});
      await branded(page);
      await nameAndPassword(page,"zitadel-admin@zitadel.localhost",adminPassword!);
      await expect(page).toHaveURL(/signedin/,{timeout:30_000});
      await branded(page);
    } finally { await context.close(); }
  }
});

test("wrong password is refused by actual matching provider", async ({page}) => {
  test.setTimeout(180_000);
  await nameAndPassword(page,"zitadel-admin@zitadel.localhost","Wrong-"+randomUUID());
  await expect(page.getByTestId("error")).toBeVisible();
  await expect(page).not.toHaveURL(/signedin/);
});

test("real provider TOTP enrollment, invalid factor denied, valid factor completes sign-in", async ({browser}) => {
  test.setTimeout(240_000);
  const name="fixture-"+randomUUID()+"@example.test";
  const pw="Komp!"+randomUUID();
  console.log("::add-mask::"+pw);
  let userId: string | undefined;
  try {
    const added=await send("/v2/users/human","POST",{
      username:name, organization:{orgId:""},profile:{givenName:"Fixture",familyName:"Owner"},
      email:{email:name,isVerified:true},password:{password:pw,changeRequired:false}
    });
    userId=added.userId;
    if (!userId || !/^[0-9]+$/.test(userId)) throw Error("Synthetic user not created");
    // Upstream fixture API creates and verifies a real TOTP factor.
    const factor=await send("/v2/users/"+userId+"/totp","POST",{});
    if (typeof factor.secret !== "string" || !factor.secret) throw Error("TOTP enrollment failed");
    console.log("::add-mask::"+factor.secret);
    const enrolled=totp.generate(factor.secret);
    await send("/v2/users/"+userId+"/totp/verify","POST",{code:enrolled});
    await expect.poll(async()=>{try{await send("/v2/users/"+userId,"GET");return true;}catch{return false;}},{timeout:30_000}).toBe(true);
    const context=await browser.newContext({viewport:{width:390,height:844},locale:"en-US"});
    try {
      const page=await context.newPage();
      await nameAndPassword(page,name,pw);
      const input=page.getByTestId("code-text-input");
      await expect(input).toBeVisible({timeout:30_000});
      await branded(page);
      // Deliberately non-numeric code, matching upstream negative acceptance test.
      const invalid="wrongcode";
      await input.fill(invalid);
      await page.getByTestId("submit-button").first().click();
      await expect(page.getByTestId("error")).toBeVisible();
      await expect(page).not.toHaveURL(/signedin/);
      // Do not reuse the code consumed when enrolling. Wait for a fresh factor.
      await expect.poll(()=>totp.generate(factor.secret),{timeout:40_000,intervals:[1000]}).not.toBe(enrolled);
      await input.fill(totp.generate(factor.secret));
      await page.getByTestId("submit-button").first().click();
      await expect(page).toHaveURL(/signedin/,{timeout:30_000});
      await branded(page);
    } finally { await context.close(); }
  } finally { if (userId) await send("/v2/users/"+userId,"DELETE"); }
});
