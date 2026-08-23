import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform } from "react-native";

import type { UserMobileNavDensity } from "@gogocash/contracts";
import {
  DEFAULT_NAV_DENSITY_OVERRIDE,
  readStoredNavDensityOverride,
  readStoredNavDensityOverrideSync,
  writeStoredNavDensityOverride,
} from "@mobile/navigation/navDensityPreference";

type NavDensityContextValue = {
  readonly override: UserMobileNavDensity;
  readonly setOverride: (next: UserMobileNavDensity) => void;
};

const NavDensityContext = createContext<NavDensityContextValue | null>(null);

export function NavDensityProvider({ children }: PropsWithChildren) {
  const versionRef = useRef(0);
  const [override, setOverrideState] = useState<UserMobileNavDensity>(
    () => readStoredNavDensityOverrideSync() ?? DEFAULT_NAV_DENSITY_OVERRIDE,
  );

  useEffect(() => {
    if (Platform.OS === "web") {
      return;
    }
    let active = true;
    const hydrationVersion = versionRef.current;
    void (async () => {
      const stored = await readStoredNavDensityOverride();
      if (
        active &&
        stored !== null &&
        versionRef.current === hydrationVersion
      ) {
        setOverrideState(stored);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const setOverride = useCallback((next: UserMobileNavDensity) => {
    versionRef.current += 1;
    setOverrideState(next);
    void writeStoredNavDensityOverride(next);
  }, []);

  const value = useMemo(
    () => ({ override, setOverride }),
    [override, setOverride],
  );

  return (
    <NavDensityContext.Provider value={value}>
      {children}
    </NavDensityContext.Provider>
  );
}

export function useNavDensityPreference(): NavDensityContextValue {
  const context = useContext(NavDensityContext);
  if (!context) {
    return {
      override: DEFAULT_NAV_DENSITY_OVERRIDE,
      setOverride: () => undefined,
    };
  }
  return context;
}
