import { useCallback, type ReactElement } from "react";
import { Link } from "expo-router";
import type { BrandDetailSourceSection } from "@gogocash/analytics-schema";

import { trackBrandDetailNavigation } from "@mobile/analytics/brandDetailNavigation";

/**
 * Shared boundary for a user-initiated internal brand-detail navigation.
 * Navigation owns the href; telemetry receives only its validated offer id.
 */
export function BrandDetailLink({
  children,
  href,
  onPress,
  sourceSection,
}: {
  children: ReactElement;
  href: string;
  onPress?: () => void;
  sourceSection: BrandDetailSourceSection;
}) {
  const handlePress = useCallback(() => {
    trackBrandDetailNavigation({ href, sourceSection });
    onPress?.();
  }, [href, onPress, sourceSection]);

  return (
    <Link asChild href={href as never} onPress={handlePress}>
      {children}
    </Link>
  );
}
