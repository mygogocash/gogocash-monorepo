import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { metadata } from "./layout";

// `next/font/google` ships an empty module outside a Next build, so importing
// the layout without this throws "Outfit is not a function".
vi.mock("next/font/google", () => ({
  // DM Sans is the customer app's face, loaded as a variable for the coupon
  // preview to render in (owner, 2026-09-05).
  DM_Sans: () => ({ variable: "font-customer-app" }),
  Outfit: () => ({ className: "font-outfit" }),
}));
vi.mock("next/script", () => ({
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/providers/ClientProviders", () => ({
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

const MOCK_BANNER_LABEL = "Internal use only, mock data";

async function renderRootLayout(apiUrl: string | undefined) {
  if (apiUrl === undefined) {
    delete process.env.NEXT_PUBLIC_API_URL;
  } else {
    process.env.NEXT_PUBLIC_API_URL = apiUrl;
  }
  vi.resetModules();
  const { default: RootLayout } = await import("./layout");
  return renderToStaticMarkup(
    <RootLayout>
      <p>content</p>
    </RootLayout>,
  );
}

describe("RootLayout metadata", () => {
  it("tells crawlers not to index admin HTML even if robots.txt is ignored", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});

describe("RootLayout top inset", () => {
  const originalApiUrl = process.env.NEXT_PUBLIC_API_URL;

  afterEach(() => {
    if (originalApiUrl == null) {
      delete process.env.NEXT_PUBLIC_API_URL;
    } else {
      process.env.NEXT_PUBLIC_API_URL = originalApiUrl;
    }
  });

  /**
   * The inset exists for exactly one reason: to reserve space for the `fixed`
   * InternalMockBanner. The banner renders only when no real API is configured,
   * but the reservation used to be unconditional — so production shipped 32px
   * of padding for an element that was never there, which put every
   * full-viewport page 32px into overflow with no content in it.
   *
   * Asserted as an invariant rather than a literal class so it survives a
   * refactor of how the space is reserved.
   */
  it.each([
    ["no API configured (mock mode)", undefined, true],
    ["blank API URL (still mock mode)", "   ", true],
    ["a real API configured (production)", "https://api.gogocash.co", false],
  ])(
    "given %s > then reserved space matches banner presence",
    async (_label, apiUrl, expectsBanner) => {
      const html = await renderRootLayout(apiUrl);

      const bannerRendered = html.includes(MOCK_BANNER_LABEL);
      const insetReserved = !html.includes("--app-top-inset:0px");

      expect(bannerRendered).toBe(expectsBanner);
      expect(insetReserved).toBe(expectsBanner);
    },
  );

  it("publishes the inset as a custom property full-viewport layouts can subtract", async () => {
    // The auth layout sizes itself as calc(100dvh - var(--app-top-inset)), so
    // the property has to be present in both modes for that maths to resolve.
    const production = await renderRootLayout("https://api.gogocash.co");
    const mock = await renderRootLayout(undefined);

    expect(production).toContain("--app-top-inset:0px");
    expect(mock).toContain("--app-top-inset:2rem");
  });
});
