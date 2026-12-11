"use client";

// Presentation-only adaptation: the original BaseButton and provider form
// action still submit the real upstream identity-provider intent.
import { forwardRef } from "react";
import { BaseButton, SignInWithIdentityProviderProps } from "./base-button";

export const SignInWithGoogle = forwardRef<HTMLButtonElement, SignInWithIdentityProviderProps>(
  function SignInWithGoogle({ children, name, className = "", ...props }, ref) {
    return (
      <BaseButton {...props} ref={ref} className={`komp-google-button ${className}`}
        aria-label={props["aria-label"] || (name && name.trim().toLowerCase() !== "google" ? `Continue with Google: ${name}` : "Continue with Google")}>
        <img src={(process.env.NEXT_PUBLIC_BASE_PATH || "") + "/komplyint/google-continue.png"}
          alt="Continue with Google" width={189} height={40} className="komp-google-art" />
        {children || (name && name.trim().toLowerCase() !== "google" ? <span className="komp-google-provider">{name}</span> : null)}
      </BaseButton>
    );
  },
);
