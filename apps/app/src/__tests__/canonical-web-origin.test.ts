import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getConfiguredFrontendOrigin,
  redirectWebAliasToCanonicalHost,
  resolveLineLoginOrigin,
  shouldRedirectToCanonicalWebOrigin,
} from "@mobile/auth/canonicalWebOrigin";

describe("canonicalWebOrigin", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("getConfiguredFrontendOrigin > given EXPO_PUBLIC_FRONTEND_URL > returns origin", () => {
    expect(
      getConfiguredFrontendOrigin("https://app-staging.gogocash.co/"),
    ).toBe("https://app-staging.gogocash.co");
  });

  it("resolveLineLoginOrigin > prefers configured frontend over the current alias host", () => {
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://app-staging.gogocash.co");
    expect(resolveLineLoginOrigin("https://staging.gogocash.co/login")).toBe(
      "https://app-staging.gogocash.co",
    );
  });

  it("resolveLineLoginOrigin > keeps the registered app host when configured frontend is stale", () => {
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://gogocash.co");

    expect(resolveLineLoginOrigin("https://app.gogocash.co/login")).toBe(
      "https://app.gogocash.co",
    );
  });

  it.each([
    "https://gogocash.co/login",
    "https://www.gogocash.co/register",
    "https://beta.gogocash.co/login",
  ])(
    "resolveLineLoginOrigin > production auth alias %s > uses the registered app host",
    (currentHref) => {
      vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://gogocash.co");

      expect(resolveLineLoginOrigin(currentHref)).toBe(
        "https://app.gogocash.co",
      );
    },
  );

  it("shouldRedirectToCanonicalWebOrigin > redirects staging.gogocash.co alias to app-staging", () => {
    expect(
      shouldRedirectToCanonicalWebOrigin(
        "https://staging.gogocash.co/login?callbackUrl=%2Fwallet",
        "https://app-staging.gogocash.co",
      ),
    ).toBe("https://app-staging.gogocash.co/login?callbackUrl=%2Fwallet");
  });

  it("shouldRedirectToCanonicalWebOrigin > leaves the canonical host alone", () => {
    expect(
      shouldRedirectToCanonicalWebOrigin(
        "https://app-staging.gogocash.co/login",
        "https://app-staging.gogocash.co",
      ),
    ).toBeNull();
  });

  it("shouldRedirectToCanonicalWebOrigin > redirects every legacy beta path to the canonical production app host", () => {
    expect(
      shouldRedirectToCanonicalWebOrigin(
        "https://beta.gogocash.co/shop/offer-1?ref=email#terms",
        "https://app.gogocash.co",
      ),
    ).toBe("https://app.gogocash.co/shop/offer-1?ref=email#terms");
  });

  it("shouldRedirectToCanonicalWebOrigin > does not redirect unrelated hosts", () => {
    expect(
      shouldRedirectToCanonicalWebOrigin(
        "http://localhost:8081/login",
        "https://app-staging.gogocash.co",
      ),
    ).toBeNull();
  });

  it("shouldRedirectToCanonicalWebOrigin > redirects www non-auth routes to apex when Path B canonical is gogocash.co", () => {
    expect(
      shouldRedirectToCanonicalWebOrigin(
        "https://www.gogocash.co/shop?category=fashion",
        "https://gogocash.co",
      ),
    ).toBe("https://gogocash.co/shop?category=fashion");
  });

  it.each([
    "https://gogocash.co/login?callbackUrl=%2Fwallet",
    "https://www.gogocash.co/register",
    "https://beta.gogocash.co/login",
  ])(
    "shouldRedirectToCanonicalWebOrigin > production auth route %s > redirects to provider-approved app host",
    (currentHref) => {
      const current = new URL(currentHref);
      expect(
        shouldRedirectToCanonicalWebOrigin(currentHref, "https://gogocash.co"),
      ).toBe(
        `https://app.gogocash.co${current.pathname}${current.search}${current.hash}`,
      );
    },
  );

  it("shouldRedirectToCanonicalWebOrigin > genuinely beta-configured artifact > keeps beta auth isolated", () => {
    expect(
      shouldRedirectToCanonicalWebOrigin(
        "https://beta.gogocash.co/login",
        "https://beta.gogocash.co",
      ),
    ).toBeNull();
  });

  it("shouldRedirectToCanonicalWebOrigin > leaves apex non-auth routes alone when already canonical", () => {
    expect(
      shouldRedirectToCanonicalWebOrigin(
        "https://gogocash.co/shop",
        "https://gogocash.co",
      ),
    ).toBeNull();
  });

  it("redirectWebAliasToCanonicalHost > apex /login > replaces to the Firebase-authorized app host", () => {
    const replace = vi.fn();
    vi.stubEnv("EXPO_PUBLIC_FRONTEND_URL", "https://gogocash.co");
    vi.stubGlobal("window", {
      location: {
        href: "https://gogocash.co/login",
        replace,
      },
    });

    expect(redirectWebAliasToCanonicalHost()).toBe(true);
    expect(replace).toHaveBeenCalledWith("https://app.gogocash.co/login");
  });

  it("root layout > remounts canonical redirect on expo-router pathname changes", () => {
    const layout = readFileSync(
      path.resolve(__dirname, "../../app/_layout.tsx"),
      "utf8",
    );
    const redirect = readFileSync(
      path.resolve(__dirname, "../auth/CanonicalWebHostRedirect.tsx"),
      "utf8",
    );

    expect(layout).toContain("CanonicalWebHostRedirect");
    expect(redirect).toContain("usePathname");
    expect(redirect).toContain("redirectWebAliasToCanonicalHost");
  });

  it("nginx > redirects the legacy beta hostname before serving the static app", () => {
    const nginx = readFileSync(
      path.resolve(__dirname, "../../nginx.conf.template"),
      "utf8",
    );

    expect(nginx).toContain("server_name  beta.gogocash.co;");
    expect(nginx).toContain("return 308 https://app.gogocash.co$request_uri;");
    expect(nginx).toContain("listen       ${PORT} default_server;");
    expect(nginx).not.toContain("if ($host");
  });

  it("nginx > proxies Firebase auth helpers on the app origin for Safari redirects", () => {
    const nginx = readFileSync(
      path.resolve(__dirname, "../../nginx.conf.template"),
      "utf8",
    );

    expect(nginx).toMatch(/location\s+\^~\s+\/__\/auth\//);
    expect(nginx).toContain(
      "proxy_pass https://${FIREBASE_HELPER_HOST};",
    );
    expect(nginx).toContain(
      "proxy_set_header Host ${FIREBASE_HELPER_HOST};",
    );
    expect(nginx).toContain(
      "proxy_ssl_name ${FIREBASE_HELPER_HOST};",
    );
    expect(nginx).not.toContain("proxy_set_header X-Forwarded-Host");
  });

  it("Dockerfile.web > passes the configured Firebase helper into nginx", () => {
    const dockerfile = readFileSync(
      path.resolve(__dirname, "../../Dockerfile.web"),
      "utf8",
    );

    expect(dockerfile).toContain(
      "ARG EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN=gogocash-7518f.firebaseapp.com",
    );
    expect(dockerfile).toContain(
      "ENV FIREBASE_HELPER_HOST=$EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN",
    );
    expect(dockerfile).toContain(
      "NGINX_ENVSUBST_FILTER=^(PORT|FIREBASE_HELPER_HOST|SHARE_API_HOST)$",
    );
  });

  it.each(["Dockerfile.web.depot", "Dockerfile.web.railway"])(
    "%s > validates and bakes the configured Firebase helper into nginx",
    (name) => {
      const dockerfile = readFileSync(
        path.resolve(__dirname, `../../${name}`),
        "utf8",
      );

      expect(dockerfile.match(/ARG EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN/g)).toHaveLength(1);
      expect(dockerfile).toContain(
        '""|*[!A-Za-z0-9.-]*) echo "Invalid Firebase auth domain"',
      );
      expect(dockerfile).toContain(
        'sed "s/\\${FIREBASE_HELPER_HOST}/${EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN}/g"',
      );
      expect(dockerfile).toContain(
        "COPY --from=build /tmp/nginx.conf.template /etc/nginx/templates/default.conf.template",
      );
      expect(dockerfile).toContain("NGINX_ENVSUBST_FILTER=^PORT$");
    },
  );
});
