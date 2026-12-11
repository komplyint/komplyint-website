"use client";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";

export function AccountModeSwitch({mode, allowed, requestId, organization}: {
  mode: "signin" | "signup"; allowed: boolean; requestId?: string; organization?: string;
}) {
  const locale = useLocale().split("-")[0];
  const signin = useTranslations("loginname");
  const signup = useTranslations("register");
  if (!allowed) return null;
  const labels = locale === "fi" ? ["Kirjaudu", "Rekisteröidy"] : locale === "sv" ? ["Logga in", "Registrera dig"] :
    locale === "en" ? ["Sign in", "Sign up"] : [signin("title"), signup("title")];
  const query = new URLSearchParams();
  if (requestId) query.set("requestId", requestId);
  if (organization) query.set("organization", organization);
  const suffix = query.size ? "?" + query.toString() : "";
  return (
    <nav className="komp-mode-switch" aria-label="Account access">
      <Link href={"/loginname" + suffix} aria-current={mode === "signin" ? "page" : undefined} data-testid="komp-signin">{labels[0]}</Link>
      <Link href={"/register" + suffix} aria-current={mode === "signup" ? "page" : undefined} data-testid="register-button">{labels[1]}</Link>
    </nav>
  );
}
