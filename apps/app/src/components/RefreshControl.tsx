import { RefreshControl as NativeRefreshControl, type RefreshControlProps } from "react-native";

import { playHaptic } from "@mobile/lib/hapticMoment";

/*
 * The app's pull to refresh: React Native's control, plus one `refreshStart`
 * tick the moment a pull is let go and the re-read starts. The refresh landing
 * stays silent. Every page uses this one; refresh-control-import-guard.test.ts
 * fails a page that imports React Native's control directly and so loses the
 * tick.
 *
 * ScrollView clones this element and, on Android, hands it the scroller as a
 * child, so every prop (children included) passes straight through.
 */
export function RefreshControl({ onRefresh, ...rest }: RefreshControlProps) {
  return (
    <NativeRefreshControl
      {...rest}
      onRefresh={
        onRefresh
          ? () => {
              playHaptic("refreshStart");
              return onRefresh();
            }
          : undefined
      }
    />
  );
}
