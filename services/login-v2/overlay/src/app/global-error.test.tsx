import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import GlobalError from "./global-error";

// next-intl is deliberately not mocked and no NextIntlClientProvider is rendered:
// global-error replaces the root layout, so it must render without either.
describe("GlobalError", () => {
  afterEach(cleanup);

  test("shows a safe branded error and retry without a next-intl provider", () => {
    const reset = vi.fn();
    // an <html> element cannot be rendered into the default <div> container
    const { getByText, getByRole, queryByText } = render(<GlobalError error={new Error("Error in input stream")} reset={reset} />, {
      container: document,
    });

    expect(getByText("Unable to complete sign-in. Please try again.")).toBeTruthy();
    expect(queryByText(/Error in input stream/)).toBeNull();
    expect(getByRole("img", { name: "Komplyint" })).toBeTruthy();

    fireEvent.click(getByRole("button", { name: "Try Again" }));
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
