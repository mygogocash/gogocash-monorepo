import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { dynamic, metadata } from "./layout";

// `next/font/google` ships an empty module outside a Next build, so importing
// the layout without this throws "Outfit is not a function".
const fontCalls = vi.hoisted(
  () => [] as Array<{ variable?: string; axes?: string[]; preload?: boolean }>,
);
vi.mock("next/font/google", () => ({
  // DM Sans is the customer app's face, loaded as a variable for the coupon
  // preview to render in (owner, 2026-09-05), and again with its optical-size
  // axis for the admin redesign, as the boards load it.
  DM_Sans: (options: { variable?: string; axes?: string[] }) => {
    fontCalls.push(options);
    return { variable: (options.variable ?? "").replace(/^--/, "") };
  },
  Outfit: () => ({ className: "font-outfit" }),
  // Geist and Geist Mono are the Loopo look's faces (`loopo` piece).
  Geist: (options: { variable?: string; preload?: boolean }) => {
    fontCalls.push(options);
    return { variable: (options.variable ?? "").replace(/^--/, "") };
  },
  Geist_Mono: (options: { variable?: string; preload?: boolean }) => {
    fontCalls.push(options);
    return { variable: (options.variable ?? "").replace(/^--/, "") };
  },
}));
vi.mock("next/script", () => ({
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/providers/ClientProviders", () => ({
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/lib/getServerAdminSession", () => ({
  getServerAdminSession: vi.fn().mockResolvedValue(null),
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
  const element = await RootLayout({ children: <p>content</p> });
  return renderToStaticMarkup(element);
}

describe("RootLayout metadata", () => {
  it("tells crawlers not to index admin HTML even if robots.txt is ignored", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("exports force-dynamic so dynamic [id] routes never fail static-to-dynamic at runtime", () => {
    expect(dynamic).toBe("force-dynamic");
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

describe("RootLayout fonts", () => {
  it("given the redesign > then DM Sans loads with its optical-size axis, as the boards load it (opsz 9..40)", async () => {
    await renderRootLayout("https://api.gogocash.co");
    expect(fontCalls).toContainEqual(
      expect.objectContaining({ variable: "--font-ggc-face", axes: ["opsz"] }),
    );
  });

  it("given the coupon preview > then its customer-app face stays as it was, without the axis", async () => {
    await renderRootLayout("https://api.gogocash.co");
    const customer = fontCalls.find(
      (call) => call.variable === "--font-customer-app",
    );
    expect(customer?.axes).toBeUndefined();
  });

  it("given both faces > then the body carries both variables", async () => {
    const html = await renderRootLayout("https://api.gogocash.co");
    expect(html).toContain("font-customer-app");
    expect(html).toContain("font-ggc-face");
  });
});

describe("RootLayout Loopo look", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("given the Loopo faces > then they load as variables, not preloaded", async () => {
    await renderRootLayout("https://api.gogocash.co");
    for (const variable of ["--font-loopo-face", "--font-loopo-mono"]) {
      expect(fontCalls).toContainEqual(
        expect.objectContaining({ variable, preload: false }),
      );
    }
  });

  it("given the mix with frame and loopo > then <html> carries the look", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,loopo");
    const html = await renderRootLayout("https://api.gogocash.co");
    expect(html).toMatch(/<html[^>]*data-ggc-theme="loopo"/);
  });

  it("given production's mix > then <html> is as it was", async () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    const html = await renderRootLayout("https://api.gogocash.co");
    expect(html).not.toContain("data-ggc-theme");
  });
});
