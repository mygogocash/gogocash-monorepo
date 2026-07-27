/**
 * Vendor-agnostic PostHog surface shared by the web (posthog-js) and native
 * (posthog-react-native) runtimes. Platform modules implement this contract;
 * bus.ts / adapters never import a vendor SDK.
 */

export type PostHogClientConfig = {
  posthogKey?: string;
  posthogHost?: string;
};

export type CreatePostHogClientOptions = {
  analyticsConsentGranted?: boolean;
};

export type PostHogPropertyValue = string | number | boolean | null;

export type PostHogClientSurface = {
  capture: (
    event: string,
    properties?: Record<string, PostHogPropertyValue>,
  ) => void;
  identify: (
    distinctId: string,
    properties?: Record<string, PostHogPropertyValue>,
  ) => void;
  reset: () => void;
  screen?: (...args: unknown[]) => void;
  debug?: (...args: unknown[]) => void;
  flush?: () => void;
  optIn?: () => void;
  optOut?: () => void | Promise<void>;
  shutdown?: (ms?: number) => void | Promise<void>;
  setPersistedProperty?: (key: string, value: unknown) => void;
};

/**
 * No-op client used when analytics is unconfigured OR when the real client
 * cannot initialize. capture/identify/reset are present so every consumer
 * no-ops cleanly. Native mounts this through <PostHogProvider> so usePostHog()
 * always resolves a client from context.
 */
export const noOpPostHogClient: PostHogClientSurface = {
  capture: () => undefined,
  identify: () => undefined,
  reset: () => undefined,
  screen: () => undefined,
  debug: () => undefined,
  flush: () => undefined,
  optIn: () => undefined,
  optOut: () => undefined,
};

/**
 * Dual-SDK contract. Implemented by createPostHogClient.web.ts /
 * createPostHogClient.native.ts. Methods:
 * - start / stop — construct / tear down the live vendor client
 * - setConsent — grant or withdraw product_analytics mid-session
 * - setRoute — current pathname (replay gate / super-property feed)
 * - capture / identify / reset — event surface (also exposed via the bus adapter)
 */
export interface PostHogAnalyticsContract {
  start: (
    config: PostHogClientConfig | null | undefined,
    options?: CreatePostHogClientOptions,
  ) => PostHogClientSurface;
  stop: () => void;
  setConsent: (granted: boolean) => void;
  setRoute: (pathname: string) => void;
  capture: (
    event: string,
    properties?: Record<string, PostHogPropertyValue>,
  ) => void;
  identify: (
    distinctId: string,
    traits?: Record<string, PostHogPropertyValue>,
  ) => void;
  reset: () => void;
}
