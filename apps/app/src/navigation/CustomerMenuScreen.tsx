import {
  startTransition,
  useEffect,
  useState,
  type PropsWithChildren,
} from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { RouteLoadingSkeleton } from "@mobile/components/Skeleton";
import { useCopy } from "@mobile/i18n/useCopy";
import { useLaunchDestinationPainted } from "@mobile/launch/launchStore";
import {
  BottomNavHostProvider,
  useBottomNavHosted,
} from "@mobile/navigation/bottomNavHost";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { HostedBottomNav } from "@mobile/navigation/HostedBottomNav";
import { Text } from "@mobile/theme/AppText";
import { useThemeColors } from "@mobile/theme/ThemeProvider";

type Props = PropsWithChildren<{ title: string }>;

/** Let the destination paint before mounting a large menu screen's content. */
export function CustomerMenuScreen(props: Props) {
  const variant = useCustomerShellVariant();
  const hosted = useBottomNavHosted();
  const colors = useThemeColors();
  // Launch V2: a main-shell screen painted under the launch overlay. Legacy and
  // desktop render their content in this very commit, so that IS the first
  // paint; v2 reports from DeferredMenuContent once its content replaces the
  // skeleton (the skeleton is not a destination).
  useLaunchDestinationPainted(variant === "v2" ? null : "home");
  if (variant !== "v2") return <>{props.children}</>;
  if (hosted) return <DeferredMenuContent {...props} />;
  return (
    <BottomNavHostProvider>
      <View style={[styles.root, { backgroundColor: colors.background }]}>
        <DeferredMenuContent {...props} />
        <HostedBottomNav />
      </View>
    </BottomNavHostProvider>
  );
}

function DeferredMenuContent({ children, title }: Props) {
  const [ready, setReady] = useState(false);
  const colors = useThemeColors();
  const insets = useSafeAreaInsets();
  const tc = useCopy();
  useLaunchDestinationPainted(ready ? "home" : null);
  useEffect(() => {
    let cancelled = false;
    // A single rAF runs before paint. Yield through a second frame so the
    // skeleton and live dock can reach the display before content work starts.
    // There is no minimum loading timer and retained screens never reset.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (!cancelled) startTransition(() => setReady(true));
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, []);
  if (ready) return <>{children}</>;
  return (
    <View
      testID="customer-menu-skeleton"
      style={[
        styles.root,
        styles.placeholder,
        { backgroundColor: colors.background, paddingTop: insets.top + 24 },
      ]}
    >
      <Text
        accessibilityRole="header"
        style={[styles.title, { color: colors.ink }]}
      >
        {tc(title)}
      </Text>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={`${tc("Loading…")} ${tc(title)}`}
      >
        <RouteLoadingSkeleton />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  placeholder: { paddingHorizontal: 24, paddingBottom: 104, gap: 24 },
  title: { fontSize: 24, lineHeight: 32, fontWeight: "700" },
});
