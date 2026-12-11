import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, test } from "vitest";
import { AccountModeSwitch } from "./komplyint-mode-switch";
import { KomplyintBrand } from "./komplyint-brand";
afterEach(cleanup);
const messages = { loginname: { title: "Welcome back" }, register: { title: "Register" } };
function renderSwitch(allowed: boolean, mode: "signin" | "signup") {
  return render(<NextIntlClientProvider locale="en" messages={messages}>
    <AccountModeSwitch mode={mode} allowed={allowed} requestId="oidc_fixture" organization="1234" />
  </NextIntlClientProvider>);
}
describe("Komplyint identity presentation", () => {
  test("registration switch not rendered when upstream policy denies registration", () => {
    renderSwitch(false, "signin");
    expect(screen.queryByRole("link", { name: "Sign up" })).toBeNull();
    expect(screen.queryByRole("navigation")).toBeNull();
  });
  test("real routes preserve only request and organization context", () => {
    renderSwitch(true, "signin");
    expect(screen.getByRole("link", {name:"Sign in"})).toHaveAttribute("aria-current","page");
    expect(screen.getByRole("link", {name:"Sign up"}).getAttribute("href")).toMatch(/\/register\?requestId=oidc_fixture&organization=1234$/);
    cleanup();
    renderSwitch(true, "signup");
    expect(screen.getByRole("link", {name:"Sign up"})).toHaveAttribute("aria-current","page");
    expect(screen.getByRole("link", {name:"Sign in"}).getAttribute("href")).toMatch(/\/loginname\?requestId=oidc_fixture&organization=1234$/);
  });
  test("brand uses original local asset, not a third-party image", () => {
    render(<KomplyintBrand />);
    expect(screen.getByAltText("Komplyint").getAttribute("src")).toMatch(/\/komplyint\/logo\.svg$/);
  });
});
