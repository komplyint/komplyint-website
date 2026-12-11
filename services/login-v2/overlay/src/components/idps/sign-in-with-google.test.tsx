import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SignInWithGoogle } from "./sign-in-with-google";
afterEach(cleanup);
describe("Komplyint Google artwork on upstream provider action", () => {
  test("official artwork, semantic submit, actual click handler and provider props", () => {
    const clicked = vi.fn();
    render(<SignInWithGoogle name="Google" e2e="google" onClick={clicked} />);
    const button = screen.getByRole("button", { name: "Continue with Google", exact: true });
    expect(button).toHaveAttribute("type", "submit");
    expect(button).toHaveAttribute("e2e", "google");
    const art = screen.getByAltText("Continue with Google");
    expect(art.getAttribute("src")).toMatch(/\/komplyint\/google-continue\.png$/);
    expect(art).toHaveAttribute("width", "189");
    expect(art).toHaveAttribute("height", "40");
    fireEvent.click(button);
    expect(clicked).toHaveBeenCalledOnce();
  });
  test("distinct configured provider names remain visible, never silently merge identities", () => {
    render(<SignInWithGoogle name="Existing business account" />);
    expect(screen.getByText("Existing business account")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with Google: Existing business account" })).toBeInTheDocument();
  });
});
