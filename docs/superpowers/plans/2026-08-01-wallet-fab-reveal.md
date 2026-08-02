# Wallet FAB Reveal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Wallet bottom-nav button a signature brand transition — a green circle expanding from the button to reveal the Wallet screen.

**Architecture:** An absolutely-positioned circular `View` anchored at the FAB's measured centre, scaled from `0` past the screen diagonal. Only `transform: [{ scale }]` and `opacity` animate, so it runs with `useNativeDriver: true` — off the JS thread, no layout passes, no new dependency. Navigation fires at 60% progress so the Wallet screen is mounted before the circle clears.

**Tech Stack:** React Native `Animated` (built-in), existing `motion.ts` tokens, existing `useReducedMotion` hook, Vitest.

## Global Constraints

Every task's requirements implicitly include these.

- **Never** write `import * as X from "react-native"` or `await import("react-native")`. Metro compiles namespace imports to `metroImportAll`, which enumerates react-native's barrel and invokes lazy getters like `PushNotificationIOS`, aborting the process. Named imports (`import { Animated } from "react-native"`) are safe and required. See `src/lib/haptics.ts:30`.
- Animate **only** `transform` and `opacity`. Never `width`, `height`, `top`, `left`, `margin`, or `padding` — per `knowledge/practice/latency-budget.md`.
- Every `Animated.timing` call sets `useNativeDriver: true`.
- Reduce-motion means **no animation at all**, not a shorter one.
- No new dependencies. The change must ship over OTA.
- Duration: `motion.duration.emphasis` (320). Easing: `motion.easing.out`. Never literals.
- Brand colour comes from `useThemeColors().primaryDark`, never a hex literal.

**Spec deviation:** the spec proposed a `motion.native.ts` translation layer. It is **not needed** — `motion.duration.emphasis` is already numeric (320) and `motion.easing.out` is already a `(x: number) => number` easing function (`src/theme/motion.ts:1`), both directly accepted by `Animated.timing`. Task list omits it. Only `motion.transition.*` is CSS-shaped, and this feature does not use it.

## File Structure

| File | Responsibility |
| --- | --- |
| `src/hooks/useWalletReveal.ts` (create) | Owns the `Animated.Value`, timing, navigation trigger, reduce-motion bail-out, unmount cleanup. No navigation or view knowledge. |
| `src/components/WalletRevealOverlay.tsx` (create) | Presentational. Given an origin and progress, renders the expanding circle. Pure. |
| `src/components/CustomerMobileBottomNav.tsx` (modify) | Measures the FAB, calls the hook, renders the overlay. |
| `src/__tests__/wallet-reveal.render.test.tsx` (create) | Tests for the hook and the overlay. |

---

### Task 1: `useWalletReveal` hook

**Files:**
- Create: `apps/app/src/hooks/useWalletReveal.ts`
- Test: `apps/app/src/__tests__/wallet-reveal.render.test.tsx`

**Interfaces:**
- Consumes: `useReducedMotion(): boolean` from `@mobile/hooks/useReducedMotion`; `motion` from `@mobile/theme/motion`.
- Produces:
  - `type RevealOrigin = { readonly x: number; readonly y: number }`
  - `WALLET_REVEAL_NAVIGATE_AT = 0.6`
  - `useWalletReveal(): { progress: Animated.Value; origin: RevealOrigin | null; active: boolean; start: (origin: RevealOrigin | null, onNavigate: () => void) => void }`

- [ ] **Step 1: Write the failing test**

Create `apps/app/src/__tests__/wallet-reveal.render.test.tsx`:

```tsx
import { act, renderHook } from "@testing-library/react-native";
import { describe, expect, it, vi } from "vitest";

const reducedMotion = vi.hoisted(() => ({ value: false }));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => reducedMotion.value,
}));

import { useWalletReveal } from "@mobile/hooks/useWalletReveal";

describe("useWalletReveal", () => {
  it("given reduced motion > then navigates immediately without animating", () => {
    reducedMotion.value = true;
    const onNavigate = vi.fn();
    const { result } = renderHook(() => useWalletReveal());

    act(() => {
      result.current.start({ x: 10, y: 20 }, onNavigate);
    });

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(result.current.active).toBe(false);
  });

  it("given a null origin > then still navigates rather than blocking the Wallet", () => {
    reducedMotion.value = false;
    const onNavigate = vi.fn();
    const { result } = renderHook(() => useWalletReveal());

    act(() => {
      result.current.start(null, onNavigate);
    });

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(result.current.active).toBe(false);
  });

  it("given motion is allowed > then activates and records the origin", () => {
    reducedMotion.value = false;
    const onNavigate = vi.fn();
    const { result } = renderHook(() => useWalletReveal());

    act(() => {
      result.current.start({ x: 187, y: 700 }, onNavigate);
    });

    expect(result.current.active).toBe(true);
    expect(result.current.origin).toEqual({ x: 187, y: 700 });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/app && npx vitest run --config vitest.render.config.ts src/__tests__/wallet-reveal.render.test.tsx`
Expected: FAIL — cannot resolve `@mobile/hooks/useWalletReveal`.

- [ ] **Step 3: Write minimal implementation**

Create `apps/app/src/hooks/useWalletReveal.ts`:

```ts
import { useCallback, useEffect, useRef, useState } from "react";
import { Animated } from "react-native";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { motion } from "@mobile/theme/motion";

export type RevealOrigin = { readonly x: number; readonly y: number };

/** Navigate at 60% so the Wallet screen mounts while the circle still covers it. */
export const WALLET_REVEAL_NAVIGATE_AT = 0.6;

export type WalletReveal = {
  readonly progress: Animated.Value;
  readonly origin: RevealOrigin | null;
  readonly active: boolean;
  readonly start: (origin: RevealOrigin | null, onNavigate: () => void) => void;
};

export function useWalletReveal(): WalletReveal {
  const reduced = useReducedMotion();
  const progress = useRef(new Animated.Value(0)).current;
  const [origin, setOrigin] = useState<RevealOrigin | null>(null);
  const [active, setActive] = useState(false);
  const animation = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    return () => {
      animation.current?.stop();
      animation.current = null;
    };
  }, []);

  const start = useCallback(
    (nextOrigin: RevealOrigin | null, onNavigate: () => void) => {
      // Reduce-motion and a failed measurement both mean: just go. Navigation
      // is never gated on the animation.
      if (reduced || !nextOrigin) {
        onNavigate();
        return;
      }

      setOrigin(nextOrigin);
      setActive(true);
      progress.setValue(0);

      const navigateTimer = setTimeout(
        onNavigate,
        motion.duration.emphasis * WALLET_REVEAL_NAVIGATE_AT,
      );

      animation.current = Animated.timing(progress, {
        toValue: 1,
        duration: motion.duration.emphasis,
        easing: motion.easing.out,
        useNativeDriver: true,
      });
      animation.current.start(() => {
        clearTimeout(navigateTimer);
        setActive(false);
        animation.current = null;
      });
    },
    [progress, reduced],
  );

  return { progress, origin, active, start };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd apps/app && npx vitest run --config vitest.render.config.ts src/__tests__/wallet-reveal.render.test.tsx`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add apps/app/src/hooks/useWalletReveal.ts apps/app/src/__tests__/wallet-reveal.render.test.tsx
git commit -m "feat(app): add the Wallet reveal timing hook"
```

---

### Task 2: `WalletRevealOverlay` component

**Files:**
- Create: `apps/app/src/components/WalletRevealOverlay.tsx`
- Modify: `apps/app/src/__tests__/wallet-reveal.render.test.tsx` (append a describe block)

**Interfaces:**
- Consumes: `RevealOrigin` from Task 1; `useThemeColors()` from `@mobile/theme/ThemeProvider`.
- Produces: `WalletRevealOverlay({ origin, progress, active }: { origin: RevealOrigin | null; progress: Animated.Value; active: boolean }): JSX.Element | null`

- [ ] **Step 1: Write the failing test**

Append to `apps/app/src/__tests__/wallet-reveal.render.test.tsx`:

```tsx
import { Animated } from "react-native";
import { render } from "@testing-library/react-native";

import { WalletRevealOverlay } from "@mobile/components/WalletRevealOverlay";

describe("WalletRevealOverlay", () => {
  it("given inactive > then renders nothing", () => {
    const { queryByTestId } = render(
      <WalletRevealOverlay
        origin={{ x: 10, y: 20 }}
        progress={new Animated.Value(0)}
        active={false}
      />,
    );

    expect(queryByTestId("wallet-reveal-circle")).toBeNull();
  });

  it("given active with an origin > then renders the circle", () => {
    const { queryByTestId } = render(
      <WalletRevealOverlay
        origin={{ x: 10, y: 20 }}
        progress={new Animated.Value(0)}
        active
      />,
    );

    expect(queryByTestId("wallet-reveal-circle")).not.toBeNull();
  });

  it("given active without an origin > then renders nothing", () => {
    const { queryByTestId } = render(
      <WalletRevealOverlay
        origin={null}
        progress={new Animated.Value(0)}
        active
      />,
    );

    expect(queryByTestId("wallet-reveal-circle")).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/app && npx vitest run --config vitest.render.config.ts src/__tests__/wallet-reveal.render.test.tsx`
Expected: FAIL — cannot resolve `@mobile/components/WalletRevealOverlay`.

- [ ] **Step 3: Write minimal implementation**

Create `apps/app/src/components/WalletRevealOverlay.tsx`:

```tsx
import { Animated, Dimensions, StyleSheet } from "react-native";

import type { RevealOrigin } from "@mobile/hooks/useWalletReveal";
import { useThemeColors } from "@mobile/theme/ThemeProvider";

type WalletRevealOverlayProps = {
  readonly origin: RevealOrigin | null;
  readonly progress: Animated.Value;
  readonly active: boolean;
};

/**
 * Brand-green circle that expands from the Wallet FAB to cover the screen.
 * Scale and opacity only, so the caller's Animated.timing can use the native
 * driver. `pointerEvents="none"` keeps it from eating the tap that started it.
 */
export function WalletRevealOverlay({
  origin,
  progress,
  active,
}: WalletRevealOverlayProps) {
  const colors = useThemeColors();

  if (!active || !origin) {
    return null;
  }

  const { width, height } = Dimensions.get("window");
  // Radius that guarantees coverage from any origin: the full diagonal.
  const radius = Math.ceil(Math.sqrt(width * width + height * height));

  const scale = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 1],
  });

  return (
    <Animated.View
      testID="wallet-reveal-circle"
      pointerEvents="none"
      style={[
        styles.circle,
        {
          backgroundColor: colors.primaryDark,
          width: radius * 2,
          height: radius * 2,
          borderRadius: radius,
          left: origin.x - radius,
          top: origin.y - radius,
          transform: [{ scale }],
        },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  circle: {
    position: "absolute",
    zIndex: 100,
  },
});
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd apps/app && npx vitest run --config vitest.render.config.ts src/__tests__/wallet-reveal.render.test.tsx`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add apps/app/src/components/WalletRevealOverlay.tsx apps/app/src/__tests__/wallet-reveal.render.test.tsx
git commit -m "feat(app): add the Wallet reveal overlay circle"
```

---

### Task 3: Wire the FAB

**Files:**
- Modify: `apps/app/src/components/CustomerMobileBottomNav.tsx` (the `handleBottomNavPress` path at line 92 and the emphasized item at line 137)
- Modify: `apps/app/src/__tests__/wallet-reveal.render.test.tsx` (append a describe block)

**Interfaces:**
- Consumes: `useWalletReveal` (Task 1), `WalletRevealOverlay` (Task 2).
- Produces: nothing. Terminal task.

- [ ] **Step 1: Write the failing test**

Append to `apps/app/src/__tests__/wallet-reveal.render.test.tsx`:

```tsx
import { fireEvent } from "@testing-library/react-native";

import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";

describe("CustomerMobileBottomNav > Wallet FAB", () => {
  it("given reduced motion > then tapping Wallet still navigates", () => {
    reducedMotion.value = true;
    const { getByLabelText } = render(<CustomerMobileBottomNav />);

    fireEvent.press(getByLabelText("Wallet"));

    expect(routerPush).toHaveBeenCalledWith("/wallet");
  });
});
```

Note: copy the `expo-router` and `useToast` mock setup verbatim from `src/__tests__/mobile-logout-monitor.render.test.tsx` (top of file) rather than inventing a new pattern — it already mocks `router` and the theme provider the way this suite expects.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/app && npx vitest run --config vitest.render.config.ts src/__tests__/wallet-reveal.render.test.tsx`
Expected: FAIL — Wallet press does not yet route through the reveal.

- [ ] **Step 3: Write minimal implementation**

In `CustomerMobileBottomNav.tsx`, add near the other hooks:

```tsx
const walletReveal = useWalletReveal();
const walletFabRef = useRef<View | null>(null);
```

Replace the Wallet branch of `handleBottomNavPress`:

```tsx
function handleBottomNavPress(href: string) {
  if (href === "/wallet") {
    // Fire-and-forget: haptics never throws (src/lib/haptics.ts) and must not
    // delay navigation.
    void haptics.impact();
    walletFabRef.current?.measureInWindow((x, y, width, height) => {
      walletReveal.start(
        width > 0 && height > 0
          ? { x: x + width / 2, y: y + height / 2 }
          : null,
        () => router.push("/wallet" as never),
      );
    });
    return;
  }
  // ...existing branches unchanged
}
```

`haptics` is already imported in this file's dependency graph via `@mobile/lib/haptics`; add the import if absent. It is safe post-`04be35a2` — the react-native barrel import that made it fatal was removed.

Attach `ref={walletFabRef}` to the emphasized item's container, and render the overlay as the last child of the nav's root:

```tsx
<WalletRevealOverlay
  origin={walletReveal.origin}
  progress={walletReveal.progress}
  active={walletReveal.active}
/>
```

- [ ] **Step 4: Run the full render suite**

Run: `cd apps/app && npm run test:render`
Expected: PASS. Baseline before this plan is 122 files / 898 tests; expect 899+.

- [ ] **Step 5: Typecheck**

Run: `cd apps/app && npm run typecheck`
Expected: no output.

- [ ] **Step 6: Commit**

```bash
git add apps/app/src/components/CustomerMobileBottomNav.tsx apps/app/src/__tests__/wallet-reveal.render.test.tsx
git commit -m "feat(app): reveal the Wallet screen from the nav FAB"
```

---

## Device verification (not automatable)

Visual smoothness is not assertable in the render suite and must not be claimed as covered. After the change ships over OTA:

1. Tap Wallet — the green circle expands from the button, no blank frame.
2. Tap repeatedly — no stuck overlay, no leaked animation.
3. Enable **Settings → Accessibility → Motion → Reduce Motion** — Wallet opens instantly with no circle.
4. Confirm no new `GoGoCash-*.ips` crash report (`idevicecrashreport`).

## Out of scope

The `/golink` and `/wallet` routing mismatch — both live at `app/*.tsx`, outside the `(tabs)` group, so they mount as stack pushes. That is the next piece of work and is deliberately not in this plan.
