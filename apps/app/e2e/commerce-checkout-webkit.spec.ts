import { expect, test, type Page, type Route } from "@playwright/test";

const mobileSessionStorageKey = "gogocash.mobile.session.v1";
const checkoutUrl =
  "https://checkout.example.test/pay/cs_test_1517?source=webkit-e2e";
const checkoutToast = "Could not open checkout. Please try again.";

const corsHeaders = {
  "access-control-allow-headers":
    "authorization,content-type,x-pdpa-consent-id,x-posthog-distinct-id,x-posthog-session-id",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-origin": "*",
};

type CheckoutProbe = {
  cartGets: number;
  checkoutPosts: number;
  checkoutRequestBodies: unknown[];
};

function requireLoopbackOrigin(baseURL: string | undefined): string {
  if (!baseURL) {
    throw new Error("#1517 WebKit proof requires an explicit app baseURL.");
  }
  const url = new URL(baseURL);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error(
      `#1517 WebKit proof refuses non-loopback app origin: ${url.origin}`,
    );
  }
  return url.origin;
}

async function fulfillJson(route: Route, json: unknown): Promise<void> {
  await route.fulfill({ headers: corsHeaders, json });
}

async function installCheckoutHarness(
  page: Page,
  baseURL: string | undefined,
): Promise<CheckoutProbe> {
  const appOrigin = requireLoopbackOrigin(baseURL);
  const probe: CheckoutProbe = {
    cartGets: 0,
    checkoutPosts: 0,
    checkoutRequestBodies: [],
  };

  await page.addInitScript(
    ({ key, session }) => {
      window.localStorage.setItem(key, JSON.stringify(session));
      const calls: string[][] = [];
      Object.defineProperty(window, "__checkoutWindowOpenCalls", {
        configurable: false,
        value: calls,
      });
      Object.defineProperty(window, "open", {
        configurable: true,
        value: (...args: unknown[]) => {
          calls.push(args.map(String));
          return null;
        },
        writable: true,
      });
    },
    {
      key: mobileSessionStorageKey,
      session: {
        _id: "commerce-webkit-user",
        access_token: "commerce-webkit-e2e-token",
        email: "commerce-webkit@gogocash.co",
        provider: "e2e",
        username: "Commerce WebKit QA",
      },
    },
  );

  // Fail closed: the spec may run beside a reused Expo server whose embedded
  // API URL came from another environment. Fulfill every API dependency here,
  // allow only loopback app documents/assets through, and abort all remaining
  // external traffic so this test can never mint a real checkout session.
  await page.route("**/*", async (route) => {
    const request = route.request();
    const method = request.method();
    const requestUrl = new URL(request.url());
    const pathname = requestUrl.pathname;

    if (method === "OPTIONS") {
      await route.fulfill({ headers: corsHeaders, status: 204 });
      return;
    }

    if (
      method === "GET" &&
      pathname === "/legal-documents/terms/acceptance-status"
    ) {
      await fulfillJson(route, {
        accepted: null,
        current: null,
        grandfathered: false,
        required: false,
      });
      return;
    }

    if (method === "GET" && pathname === "/commerce/cart") {
      probe.cartGets += 1;
      await fulfillJson(route, {
        _id: "cart-webkit-1517",
        currency: "THB",
        items: [
          {
            currency: "THB",
            product_id: "product-webkit-1517",
            quantity: 1,
            title: "WebKit checkout item",
            unit_amount: 25900,
            variant_sku: "WEBKIT-1517",
          },
        ],
        subtotal_amount: 25900,
      });
      return;
    }

    if (method === "POST" && pathname === "/commerce/checkout/session") {
      probe.checkoutPosts += 1;
      probe.checkoutRequestBodies.push(request.postDataJSON());
      await fulfillJson(route, {
        checkout_url: checkoutUrl,
        order_id: "order-webkit-1517",
        order_number: "GGC-WEBKIT-1517",
        provider: "stripe",
        reused: false,
      });
      return;
    }

    if (requestUrl.origin === appOrigin) {
      await route.continue();
      return;
    }

    // Account/catalog warmups are unrelated to this journey. Synthetic JSON
    // keeps them deterministic; non-API external traffic is blocked outright.
    if (
      request.resourceType() === "fetch" ||
      request.resourceType() === "xhr"
    ) {
      await fulfillJson(route, {});
      return;
    }
    await route.abort("blockedbyclient");
  });

  return probe;
}

async function openCart(page: Page) {
  await page.goto("/catalog/cart", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("WebKit checkout item")).toBeVisible({
    timeout: 45_000,
  });
  return page.getByText(/^Checkout /).first();
}

async function windowOpenCallCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      (
        window as typeof window & {
          __checkoutWindowOpenCalls: string[][];
        }
      ).__checkoutWindowOpenCalls.length,
  );
}

test.describe("commerce checkout popup regression (#1517)", () => {
  test.describe.configure({ timeout: 60_000 });

  test("uses same-tab navigation in WebKit while popup blocking is active", async ({
    baseURL,
    page,
  }) => {
    const probe = await installCheckoutHarness(page, baseURL);
    const requestedCheckoutUrls: string[] = [];
    await page.route(/^https:\/\/checkout\.example\.test\//, async (route) => {
      requestedCheckoutUrls.push(route.request().url());
      await route.abort("blockedbyclient");
    });
    const checkoutButton = await openCart(page);
    expect(probe.cartGets).toBeGreaterThanOrEqual(1);

    await checkoutButton.click();

    await expect
      .poll(() => requestedCheckoutUrls, {
        message:
          "the current tab should request the server-approved checkout URL",
      })
      .toEqual([checkoutUrl]);
    expect(await windowOpenCallCount(page)).toBe(0);
    expect(probe.checkoutPosts).toBe(1);
    expect(probe.checkoutRequestBodies).toEqual([
      { idempotency_key: expect.stringMatching(/^mobile-/) },
    ]);
    await expect(page).toHaveURL(/\/catalog\/cart$/);
  });

  test("shows a typed open failure and reuses the checkout session on retry", async ({
    baseURL,
    page,
  }) => {
    const probe = await installCheckoutHarness(page, baseURL);
    const checkoutButton = await openCart(page);
    expect(probe.cartGets).toBeGreaterThanOrEqual(1);

    // `window.location.assign` is an unforgeable WebKit property. Replace only
    // the helper's explicit `globalThis.window` lookup with a forwarding proxy
    // so the real browser runs the typed SecurityError branch deterministically.
    await page.evaluate(() => {
      const actualWindow = window as typeof window & {
        __checkoutAssignAttempts?: number;
      };
      actualWindow.__checkoutAssignAttempts = 0;
      const deniedWindow = {
        location: {
          assign: (_destination: string) => {
            actualWindow.__checkoutAssignAttempts =
              (actualWindow.__checkoutAssignAttempts ?? 0) + 1;
            throw new DOMException(
              "Synthetic WebKit navigation denial",
              "SecurityError",
            );
          },
        },
      };
      const forwardingGlobal = new Proxy(actualWindow, {
        get(target, property) {
          return property === "window"
            ? deniedWindow
            : Reflect.get(target, property, target);
        },
      });
      Object.defineProperty(actualWindow, "globalThis", {
        configurable: true,
        value: forwardingGlobal,
        writable: true,
      });
    });

    await checkoutButton.click();
    await expect(page.getByText(checkoutToast)).toBeVisible();
    await expect
      .poll(() => probe.checkoutPosts, {
        message: "the first checkout attempt should mint one session",
      })
      .toBe(1);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as typeof window & {
                __checkoutAssignAttempts?: number;
              }
            ).__checkoutAssignAttempts ?? 0,
        ),
      )
      .toBe(1);

    await expect(checkoutButton).toBeVisible();
    await checkoutButton.click();

    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as typeof window & {
                __checkoutAssignAttempts?: number;
              }
            ).__checkoutAssignAttempts ?? 0,
        ),
      )
      .toBe(2);
    await expect(page.getByText(checkoutToast)).toBeVisible();
    expect(probe.checkoutPosts).toBe(1);
    expect(await windowOpenCallCount(page)).toBe(0);
  });
});
