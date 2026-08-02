import { brandAssets, brandTokens } from "./tokens";
import {
  type BrandShellConfig,
  resolveBrandShellOrigins,
  resolveBrandDestination,
} from "./destinations";
import {
  brandFooterDefinition,
  brandHeaderNavItems,
  brandLocaleRegion,
  brandSocialLinks,
  createBrandShell as createNavigationShell,
} from "./navigation";

export * from "./destinations";
export * from "./navigation";
export * from "./socialIcons";
export * from "./theme";
export * from "./themeCookie";
export * from "./tokens";

export function createBrandShell(config: BrandShellConfig) {
  const navigation = createNavigationShell(config);

  return {
    environment: config.environment,
    origins: resolveBrandShellOrigins(config),
    destinations: {
      home: resolveBrandDestination("customer-home", config),
      brands: resolveBrandDestination("customer-brands", config),
      quest: resolveBrandDestination("customer-quest", config),
      search: resolveBrandDestination("customer-search", config),
      signIn: resolveBrandDestination("customer-sign-in", config),
      profile: resolveBrandDestination("customer-profile", config),
      wallet: resolveBrandDestination("customer-wallet", config),
      learnCenter: resolveBrandDestination("learn-center", config),
      cookieSettings: resolveBrandDestination(
        "customer-cookie-settings",
        config,
      ),
    },
    headerNavItems: navigation.headerNavItems,
    footer: navigation.footer,
    localeRegion: brandLocaleRegion,
    assets: brandAssets,
    tokens: brandTokens,
  } as const;
}

export const brandShellDefinitions = {
  headerNavItems: brandHeaderNavItems,
  footer: brandFooterDefinition,
  socialLinks: brandSocialLinks,
  localeRegion: brandLocaleRegion,
  assets: brandAssets,
  tokens: brandTokens,
} as const;
