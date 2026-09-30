import { getLocales } from "expo-localization";
import {
  createContext,
  type PropsWithChildren,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { Platform } from "react-native";
import { IntlProvider } from "react-intl";

import { setAnalyticsLocale } from "@mobile/analytics/analyticsAmbient";
import { subscribeMobileSessionChange } from "@mobile/auth/session";
import { detectDeviceRegion } from "@mobile/i18n/detectDeviceRegion";
import {
  DEFAULT_LOCALE,
  isSupportedLocale,
  type Locale,
  resolveGuestLocale,
  resolveLocale,
} from "@mobile/i18n/locales";
import { readStoredLocale, readStoredLocaleSync, writeStoredLocale } from "@mobile/i18n/localeStorage";
import { syncUserLocale } from "@mobile/i18n/localeSync";
import { getLocaleMessages } from "@mobile/i18n/messages";
import { readStoredRegion, readStoredRegionSync, writeStoredRegion } from "@mobile/i18n/regionStorage";
import {
  isSupportedRegion,
  type RegionCode,
  type RegionSource,
} from "@mobile/i18n/regionTypes";
import { flushUiFontFamily, primeUiFontFamily } from "@mobile/theme/uiFontFamily";

type LocaleContextValue = {
  readonly locale: Locale;
  readonly region: RegionCode;
  readonly regionSource: RegionSource;
  readonly setLocale: (next: Locale) => void;
  readonly setRegion: (next: RegionCode) => void;
};

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function useLocale(): LocaleContextValue {
  const ctx = useContext(LocaleContext);
  if (!ctx) {
    throw new Error("useLocale must be used within <LocaleProvider>");
  }
  return ctx;
}

export function useRegion(): Pick<LocaleContextValue, "region" | "regionSource" | "setRegion"> {
  const { region, regionSource, setRegion } = useLocale();
  return { region, regionSource, setRegion };
}

function detectDeviceLocale(): Locale {
  try {
    const first = getLocales?.()[0];
    return resolveLocale(first?.languageTag ?? first?.languageCode ?? null);
  } catch {
    return DEFAULT_LOCALE;
  }
}

function readDocumentLang(): string | null {
  if (Platform.OS !== "web") {
    return null;
  }
  try {
    return typeof document === "undefined"
      ? null
      : document.documentElement.lang;
  } catch {
    return null;
  }
}

// Web can read persisted storage synchronously, so we seed the very first render
// with the stored choice (or site/device locale) — no en->stored flash. Native has no
// synchronous storage API, so it starts unresolved (null) and gates first paint
// on the async read below instead of painting the default locale first.
function resolveInitialLocale(): Locale | null {
  if (Platform.OS === "web") {
    const stored = readStoredLocaleSync();
    return isSupportedLocale(stored)
      ? stored
      : resolveGuestLocale(readDocumentLang(), detectDeviceLocale());
  }
  return null;
}

// A stored region is an explicit past pick ("user" — persisted only by
// setRegion); otherwise fall back to the device's OS region ("detected",
// never persisted, so it stays re-detectable and confirmable later).
type RegionState = { readonly code: RegionCode; readonly source: RegionSource };

function regionStateFromStored(stored: string | null): RegionState {
  return isSupportedRegion(stored)
    ? { code: stored, source: "user" }
    : { code: detectDeviceRegion(), source: "detected" };
}

function resolveInitialRegion(): RegionState | null {
  if (Platform.OS === "web") {
    return regionStateFromStored(readStoredRegionSync());
  }
  return null;
}

export function LocaleProvider({ children, fallback = null }: PropsWithChildren<{ fallback?: ReactNode }>) {
  const [locale, setLocaleState] = useState<Locale | null>(resolveInitialLocale);
  const [region, setRegionState] = useState<RegionState | null>(resolveInitialRegion);

  // Native: resolve the persisted choice (or device locale) asynchronously, then
  // commit it. Web is already seeded synchronously, so this is a no-op there.
  useEffect(() => {
    if (locale !== null && region !== null) {
      return;
    }
    let active = true;
    void (async () => {
      const [storedLocale, storedRegion] = await Promise.all([
        locale === null ? readStoredLocale() : Promise.resolve(null),
        region === null ? readStoredRegion() : Promise.resolve(null),
      ]);
      if (!active) {
        return;
      }
      if (locale === null) {
        const nextLocale = isSupportedLocale(storedLocale)
          ? storedLocale
          : resolveGuestLocale(readDocumentLang(), detectDeviceLocale());
        setLocaleState(nextLocale);
      }
      if (region === null) {
        setRegionState(regionStateFromStored(storedRegion));
      }
    })();
    return () => {
      active = false;
    };
    // Runs once on mount; state vars only read to short-circuit when already seeded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Server-side copy (notification bodies, emails) renders from `User.locale`,
  // which only exists if the client tells the API about it. Sync on every
  // resolved locale AND on every session change: the session subscription is
  // what covers sign-in, where the account may never have had a locale written
  // at all. Best-effort — `syncUserLocale` swallows its own failures and skips
  // while signed out, so this can never affect the render.
  useEffect(() => {
    if (locale === null) {
      return;
    }
    void syncUserLocale(locale);
    return subscribeMobileSessionChange(() => {
      void syncUserLocale(locale);
    });
  }, [locale]);

  const value = useMemo<LocaleContextValue | null>(
    () =>
      locale === null || region === null
        ? null
        : {
            locale,
            region: region.code,
            regionSource: region.source,
            setLocale: (next: Locale) => {
              setLocaleState(next);
              void writeStoredLocale(next);
            },
            setRegion: (next: RegionCode) => {
              const code = next.trim().toUpperCase();
              setRegionState({ code, source: "user" });
              void writeStoredRegion(code);
            },
          },
    [locale, region]
  );

  // Locale-reactive UI typeface (Phase 4 #1148). The render body only primes
  // the family (below), so text rendering in this pass gets the right face;
  // subscribers (useThemedStyles / useUiFontFamilyVersion, e.g. the bottom bar
  // icons) are notified here, after render. Notifying them during this
  // render is React's "Cannot update a component while rendering a different
  // component" error. A layout effect still runs before paint. It runs after
  // every commit, not only when `locale` changes: the prime can also happen
  // on the render where `region` resolves, and a flush with nothing pending
  // is a no-op.
  useLayoutEffect(() => {
    flushUiFontFamily();
  });

  // Keep brand-only startup content visible without flashing the default
  // locale/region. The fallback must not depend on locale context or fonts.
  // Placed after all hooks so hook order stays stable across renders.
  if (value === null) {
    return fallback;
  }

  // Sync bus ambient locale before children mount/effects so page_view super
  // properties never ship the hardcoded "en" default (D1).
  setAnalyticsLocale(value.locale);
  // Record the family for this locale without notifying anyone (see the
  // layout effect above).
  primeUiFontFamily(value.locale);

  return (
    <LocaleContext.Provider value={value}>
      <IntlProvider
        defaultLocale={DEFAULT_LOCALE}
        locale={value.locale}
        messages={getLocaleMessages(value.locale)}
        onError={(err) => {
          // Incremental i18n: un-keyed strings are expected while screens are migrated, so
          // swallow only the missing-translation noise and surface any real formatting error.
          const code = err.code as string;
          if (code === "MISSING_TRANSLATION" || code === "MISSING_DATA") {
            return;
          }
          console.error(err);
        }}
      >
        {children}
      </IntlProvider>
    </LocaleContext.Provider>
  );
}
