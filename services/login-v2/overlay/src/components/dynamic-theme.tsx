"use client";

// Adapted from ZITADEL Login V2 DynamicTheme, MIT (see upstream LICENSE).
import { BrandingSettings } from "@zitadel/proto/zitadel/settings/v2/branding_settings_pb";
import { ReactNode } from "react";
import { ThemeWrapper } from "./theme-wrapper";

export function DynamicTheme({ branding, children }: {
  children: ReactNode | ((isSideBySide: boolean) => ReactNode);
  branding?: BrandingSettings;
}) {
  // Always use the single-column form. Keep every upstream child and all
  // upstream actions, including recovery, verification, MFA and enrollment.
  const content = typeof children === "function" ? children(false) : children;
  return (
    <ThemeWrapper branding={branding}>
      <section className="komp-auth-card">{content}</section>
    </ThemeWrapper>
  );
}
