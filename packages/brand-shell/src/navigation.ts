import {
  type BrandDestinationId,
  type BrandShellConfig,
  resolveBrandDestination,
} from "./destinations";

/**
 * Picker rows for locale packs that have catalogs in this binary.
 * Keep in lockstep with `COUNTRY_LOCALE_PACKS` where `shipped: true`
 * (`packages/contracts/src/country-registry.ts`). Shipping a new pack means
 * flipping that flag AND adding a row here (PostHog inbox Wave B4).
 */
const SHIPPED_LOCALE_LANGUAGE_ROWS = [
  { code: "en", flag: "🇬🇧", label: "English" },
  { code: "th", flag: "🇹🇭", label: "ไทย" },
  { code: "vi", flag: "🇻🇳", label: "Tiếng Việt" },
] as const;

export const brandHeaderNavItems = [
  {
    id: "top-brands",
    label: "Top Brands",
    destinationId: "customer-home",
    icon: "fire",
    active: true,
  },
  {
    id: "all-brands",
    label: "Explore Brand",
    destinationId: "customer-brands",
    icon: "shop",
    active: false,
  },
  {
    id: "digital-services",
    label: "Digital Services",
    destinationId: "customer-digital-services",
    icon: "digital",
    active: false,
  },
  {
    id: "fashion",
    label: "Fashion",
    destinationId: "customer-fashion",
    icon: "fashion",
    active: false,
  },
  {
    id: "travel",
    label: "Travel",
    destinationId: "customer-travel",
    icon: "travel",
    active: false,
  },
  {
    id: "electronics",
    label: "Electronics",
    destinationId: "customer-electronics",
    icon: "electronics",
    active: false,
  },
  {
    id: "health-beauty",
    label: "Health & Beauty",
    destinationId: "customer-health-beauty",
    icon: "health",
    active: false,
  },
] as const satisfies ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly destinationId: BrandDestinationId;
  readonly icon: string;
  readonly active: boolean;
}>;

/**
 * Language picker rows come only from shipped locale packs (see
 * `SHIPPED_LOCALE_LANGUAGE_ROWS`). Unshipped identity packs stay out.
 */
export const brandLocaleRegion = {
  ariaLabel: "Choose language and region",
  defaultLanguage: "en",
  defaultRegion: "TH",
  sections: {
    language: "LANGUAGE",
    region: "REGION",
  },
  languages: [...SHIPPED_LOCALE_LANGUAGE_ROWS],
  regions: [
    { code: "TH", flag: "🇹🇭", label: "Thailand" },
    { code: "TW", flag: "🇹🇼", label: "Taiwan" },
    { code: "CN", flag: "🇨🇳", label: "China" },
    { code: "JP", flag: "🇯🇵", label: "Japan" },
    { code: "SG", flag: "🇸🇬", label: "Singapore" },
    { code: "MY", flag: "🇲🇾", label: "Malaysia" },
    { code: "MM", flag: "🇲🇲", label: "Myanmar" },
    { code: "ID", flag: "🇮🇩", label: "Indonesia" },
    { code: "PH", flag: "🇵🇭", label: "Philippines" },
    { code: "VN", flag: "🇻🇳", label: "Vietnam" },
    { code: "LA", flag: "🇱🇦", label: "Laos" },
    { code: "SEA", flag: "🌏", label: "Southeast Asia" },
  ],
} as const;

type BrandFooterItemDefinition = {
  readonly label: string;
  readonly destinationId: BrandDestinationId;
  readonly openInNewTab?: true;
};

export const brandFooterDefinition = {
  logoLabel: "GoGoCash",
  copyrightTemplate: "© {year} Copyright - Made with 💚 by GoGoCash",
  disclaimer:
    "Cashback rates, merchant availability, and product features may change. GoGoCash does not provide financial, investment, or tax advice. Saving Plus and related offerings involve risk; read terms before participating. Past performance is not indicative of future results.",
  cloudflare: {
    label: "Secured by",
    destinationId: "cloudflare",
    asset: "cloudflare-logo",
  },
  sections: [
    {
      title: "Live on Platform",
      items: [
        {
          label: "Website",
          destinationId: "customer-home",
          openInNewTab: true,
        },
        {
          label: "Telegram Mini App",
          destinationId: "telegram-mini-app",
          openInNewTab: true,
        },
        {
          label: "Line Mini App",
          destinationId: "line-mini-app",
          openInNewTab: true,
        },
      ],
    },
    {
      title: "Company",
      items: [
        {
          label: "Business Inquiries",
          destinationId: "business-inquiries",
          openInNewTab: true,
        },
        {
          label: "Careers",
          destinationId: "careers",
          openInNewTab: true,
        },
      ],
    },
    {
      title: "Resources",
      items: [
        { label: "Privacy Notice", destinationId: "customer-privacy-notice" },
        {
          label: "Terms of Service",
          destinationId: "customer-terms-of-service",
        },
        {
          label: "Learn Center",
          destinationId: "learn-center",
          openInNewTab: true,
        },
        {
          label: "Help Center",
          destinationId: "line-official",
          openInNewTab: true,
        },
        {
          label: "System Status",
          destinationId: "system-status",
          openInNewTab: true,
        },
        {
          label: "Cookie Settings",
          destinationId: "customer-cookie-settings",
        },
      ],
    },
    {
      title: "Agents",
      items: [
        {
          label: "sitemap.md",
          destinationId: "customer-sitemap",
          openInNewTab: true,
        },
        {
          label: "llms.txt",
          destinationId: "customer-llms",
          openInNewTab: true,
        },
        {
          label: "skills.md",
          destinationId: "customer-skills",
          openInNewTab: true,
        },
        {
          label: "rss.xml",
          destinationId: "customer-rss",
          openInNewTab: true,
        },
      ],
    },
  ],
} as const satisfies {
  readonly logoLabel: string;
  readonly copyrightTemplate: string;
  readonly disclaimer: string;
  readonly cloudflare: {
    readonly label: string;
    readonly destinationId: BrandDestinationId;
    readonly asset: string;
  };
  readonly sections: ReadonlyArray<{
    readonly title: string;
    readonly items: ReadonlyArray<BrandFooterItemDefinition>;
  }>;
};

export const brandSocialLinks = [
  { label: "X", href: "https://x.com/mygogocash", icon: "X" },
  { label: "Discord", href: "https://discord.gg/T9aydr2yFd", icon: "Discord" },
  {
    label: "Telegram",
    href: "https://t.me/GoGoCashOfficialChannel",
    icon: "Telegram",
  },
  { label: "Line", href: "https://lin.ee/7om5sAr", icon: "Line" },
  {
    label: "Threads",
    href: "https://www.threads.com/@mygogocash",
    icon: "Threads",
  },
  {
    label: "LinkedIn",
    href: "https://www.linkedin.com/company/gogocash",
    icon: "LinkedIn",
  },
  { label: "GitHub", href: "https://github.com/mygogocash", icon: "GitHub" },
  {
    label: "YouTube",
    href: "https://www.youtube.com/@mygogocash",
    icon: "YouTube",
  },
] as const;

export function createBrandShell(config: BrandShellConfig) {
  const headerNavItems = brandHeaderNavItems.map((item) => ({
    ...item,
    href: resolveBrandDestination(item.destinationId, config),
  }));
  const sections = brandFooterDefinition.sections.map((section) => ({
    ...section,
    items: section.items.map((item) => ({
      ...item,
      href: resolveBrandDestination(item.destinationId, config),
      external: "openInNewTab" in item && item.openInNewTab === true,
    })),
  }));

  return {
    headerNavItems,
    footer: {
      ...brandFooterDefinition,
      cloudflare: {
        label: brandFooterDefinition.cloudflare.label,
        href: resolveBrandDestination(
          brandFooterDefinition.cloudflare.destinationId,
          config,
        ),
        asset: brandFooterDefinition.cloudflare.asset,
      },
      sections,
      socialLinks: brandSocialLinks,
    },
  } as const;
}
