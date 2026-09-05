export type BrandShellEnvironment = "local" | "preview" | "production";

export type BrandShellOrigins = {
  readonly customer: string;
};

export type BrandShellConfig = {
  readonly environment: BrandShellEnvironment;
  readonly customerOrigin?: string;
  /**
   * When set, destinations whose resolved origin matches this origin are
   * returned as root-relative paths (same-origin navigation). Cross-origin
   * destinations stay absolute.
   */
  readonly currentOrigin?: string;
};

const defaultOrigins: Record<BrandShellEnvironment, BrandShellOrigins> = {
  local: {
    customer: "http://localhost:8081",
  },
  preview: {
    customer: "https://preview.gogocash.co",
  },
  production: {
    // Session-bearing Expo web host. Apex gogocash.co also serves the app.
    customer: "https://app.gogocash.co",
  },
};

const customerDestinationPaths = {
  "customer-home": "/",
  "customer-brands": "/brand",
  "customer-digital-services": "/category/Digital%20Services",
  "customer-fashion": "/category/Fashion",
  "customer-travel": "/category/Travel",
  "customer-electronics": "/category/Electronics",
  "customer-health-beauty": "/category/Health%20%26%20Beauty",
  "customer-quest": "/quest",
  "customer-search": "/search",
  "customer-sign-in": "/login",
  "customer-profile": "/profile",
  "customer-wallet": "/wallet",
  "customer-privacy-notice": "/privacy-notice",
  "customer-terms-of-service": "/terms-of-service",
  "customer-cookie-settings": "/privacy-center",
  "customer-sitemap": "/sitemap.md",
  "customer-llms": "/llms.txt",
  "customer-skills": "/skills.md",
  "customer-rss": "/rss.xml",
} as const;

/** Public Learn hub on docs.gogocash.co. Learn CMS retired 2026-07 — no per-env override. */
export const LEARN_CENTER_PUBLIC_HREF = "https://docs.gogocash.co/" as const;

/** GitBook article origin for in-app walkthroughs that still live there. */
export const LEARN_CENTER_ARTICLE_ORIGIN =
  "https://gogocash.gitbook.io/doc" as const;

const externalDestinations = {
  "business-inquiries": "mailto:info@gogocash.co",
  careers: "https://www.linkedin.com/company/gogocash",
  cloudflare: "https://www.cloudflare.com",
  "learn-center": LEARN_CENTER_PUBLIC_HREF,
  "line-mini-app": "https://miniapp.line.me/2008237918-mpplkp5Q",
  "line-official": "https://lin.ee/7om5sAr",
  "system-status": "https://status.gogocash.co/",
  "telegram-mini-app": "https://t.me/GoGoCashAppBot",
} as const;

export type CustomerBrandDestinationId = keyof typeof customerDestinationPaths;
export type ExternalBrandDestinationId = keyof typeof externalDestinations;
export type BrandDestinationId =
  | CustomerBrandDestinationId
  | ExternalBrandDestinationId;

export type BrandDestinationDefinition =
  | {
      readonly id: CustomerBrandDestinationId;
      readonly origin: "customer";
      readonly path: string;
    }
  | {
      readonly id: ExternalBrandDestinationId;
      readonly origin: "external";
      readonly href: string;
    };

function normalizeOrigin(value: string, label: string): string {
  const url = new URL(value);

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${label} must use http or https`);
  }

  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "/" && url.pathname !== "")
  ) {
    throw new Error(
      `${label} must be an origin without credentials, path, query, or hash`,
    );
  }

  return url.origin;
}

export function resolveBrandShellOrigins(
  config: BrandShellConfig,
): BrandShellOrigins {
  const defaults = defaultOrigins[config.environment];

  return {
    customer: normalizeOrigin(
      config.customerOrigin ?? defaults.customer,
      "customerOrigin",
    ),
  };
}

export function getBrandDestinationDefinition(
  id: BrandDestinationId,
): BrandDestinationDefinition {
  if (id in customerDestinationPaths) {
    return {
      id: id as CustomerBrandDestinationId,
      origin: "customer",
      path: customerDestinationPaths[id as CustomerBrandDestinationId],
    };
  }

  return {
    id: id as ExternalBrandDestinationId,
    origin: "external",
    href: externalDestinations[id as ExternalBrandDestinationId],
  };
}

function relativizeIfSameOrigin(
  absoluteHref: string,
  currentOrigin: string | undefined,
): string {
  if (!currentOrigin) {
    return absoluteHref;
  }

  const current = normalizeOrigin(currentOrigin, "currentOrigin");
  const resolved = new URL(absoluteHref);

  if (resolved.origin !== current) {
    return absoluteHref;
  }

  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
}

export function resolveBrandDestination(
  id: BrandDestinationId,
  config: BrandShellConfig,
): string {
  const definition = getBrandDestinationDefinition(id);

  if (definition.origin === "external") {
    return definition.href;
  }

  const origins = resolveBrandShellOrigins(config);
  const absoluteHref = `${origins.customer}${definition.path}`;
  return relativizeIfSameOrigin(absoluteHref, config.currentOrigin);
}

export function resolveBrandSearchHref(
  query: string,
  config: BrandShellConfig,
): string {
  const origins = resolveBrandShellOrigins(config);
  const href = new URL(`${origins.customer}/search`);
  const normalizedQuery = query.trim();

  if (normalizedQuery) {
    href.searchParams.set("q", normalizedQuery);
  }

  return relativizeIfSameOrigin(href.toString(), config.currentOrigin);
}

export function getCustomerDestinationPath(
  id: CustomerBrandDestinationId,
): string {
  return customerDestinationPaths[id];
}

export const brandEnvironmentOrigins = defaultOrigins;
