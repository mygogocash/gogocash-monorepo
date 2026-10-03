import { useEffect, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useRouter } from "expo-router";

import { trackClientEvent } from "@mobile/analytics/bus";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { isDappStoreBuild } from "@mobile/config/dappStorePayouts";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useCopy } from "@mobile/i18n/useCopy";
import { useSessionAppChrome } from "@mobile/navigation/appChrome";
import { useConsentPromptBlocker } from "@mobile/pdpa/consentPromptBlockers";
import {
  WELCOME_FREE_NOTE,
  WELCOME_HOW_IT_WORKS_TITLE,
} from "@mobile/onboarding/onboardingCopy";
import { OnboardingHowItWorksArt } from "@mobile/onboarding/v2/OnboardingHowItWorksArt";
import {
  payoutRailsForMarket,
  payoutRailsLine,
  presentedPayoutRails,
} from "@mobile/onboarding/v2/welcomeModel";
import { useTapGuard } from "@mobile/screens/v2/auth/useTapGuard";
import { Text } from "@mobile/theme/AppText";
import { ChevronRight, CircleHelp, Sparkles, X } from "@mobile/theme/icons";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

/*
 * Guest Home, value first (Welcome & Get started §4.2, owner 2026-09-27).
 *
 * - "New here?": for guests who have never signed in on this device. "Free" is
 *   true (joining has no fee). No reward (D3), no amount, no count (D4). It
 *   takes the plain "Sign in to see your cashback" strip's place: Home's
 *   cashback slot (HomeCashbackSummary) renders `GuestNewHereCard` instead of
 *   the strip when `useGuestNewHereCard()` says so, so a guest never sees both.
 * - "How cashback works": the replay of Welcome's W2, in a sheet, with the
 *   market's own payout rails line or none (D5). Dismissible, for good; the
 *   same sheet stays reachable from Account > Help (CustomerMeV2Screen).
 *   Opening it from either place is `onboarding_started` `entry_point: replay`.
 *
 * All behind app-chrome `feature.welcome_v2`, which fails closed. Mounted in
 * Home's v2 branch only, so the legacy shell never sees them.
 *
 * The W2 timeline, its strings and the rails line come from Welcome's own art,
 * copy and model (OnboardingHowItWorksArt, onboarding/onboardingCopy.ts,
 * onboarding/v2/welcomeModel.ts), so the replay can never drift from the slide.
 */

export const GUEST_WELCOME_STORAGE_KEY = "gogocash.home.guestWelcome.v1";
/**
 * No callback: after sign-up the default post-login path decides (resume or
 * "You're in"). `source` attributes signup_started to this card.
 */
export const GUEST_WELCOME_SIGN_UP_HREF = {
  pathname: "/login",
  params: { source: "home_card" },
} as const;

/** `onboarding_started` for a replay of the W2 timeline (brief §9). */
export function trackHowCashbackWorksReplay(): void {
  trackClientEvent("onboarding_started", { entry_point: "replay", variant: "welcome_v2" });
}

type GuestWelcomeMemory = {
  /** This device has had a signed-in session on Home. */
  readonly signedInOnce?: true;
  readonly howDismissed?: true;
};

export type GuestWelcomeStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

let storeOverride: GuestWelcomeStore | null = null;
/** Session latch, so an unwritable store still honours a dismissal this session. */
let sessionMemory: GuestWelcomeMemory = {};

export function resetGuestWelcomeCardsForTests(store: GuestWelcomeStore | null): void {
  storeOverride = store;
  sessionMemory = {};
}

async function resolveStore(): Promise<GuestWelcomeStore | null> {
  if (storeOverride) return storeOverride;
  if (Platform.OS === "web") {
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  }
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

function parseMemory(raw: unknown): GuestWelcomeMemory {
  if (typeof raw !== "string" || raw === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const value = parsed as Record<string, unknown>;
    return {
      ...(value.signedInOnce === true ? { signedInOnce: true as const } : {}),
      ...(value.howDismissed === true ? { howDismissed: true as const } : {}),
    };
  } catch {
    return {};
  }
}

async function readMemory(): Promise<GuestWelcomeMemory> {
  try {
    const store = await resolveStore();
    const stored = parseMemory(await store?.getItem(GUEST_WELCOME_STORAGE_KEY));
    return { ...stored, ...sessionMemory };
  } catch {
    return { ...sessionMemory };
  }
}

async function rememberMemory(patch: GuestWelcomeMemory): Promise<void> {
  sessionMemory = { ...sessionMemory, ...patch };
  try {
    const current = await readMemory();
    const store = await resolveStore();
    await store?.setItem(
      GUEST_WELCOME_STORAGE_KEY,
      JSON.stringify({ ...current, ...patch }),
    );
  } catch {
    // Non-fatal: the card may show again next session.
  }
}

/**
 * Whether "New here?" takes the guest cashback strip's place on Home (§4.2).
 * True for a guest on a device that has never had a signed-in session, while
 * Welcome 2.0 is live; false when the strip (or the member card) belongs
 * there; null while the device memory is still being read, so neither card
 * flashes first. Reads only: GuestWelcomeCards records the sign-in.
 */
export function useGuestNewHereCard(): boolean | null {
  const chrome = useSessionAppChrome();
  const live = chrome.features.welcome_v2 === "live";
  const { isAuthed, ready } = useAuthGuardSession();
  const guest = live && ready && !isAuthed;
  const [signedInOnce, setSignedInOnce] = useState<boolean | null>(null);

  useEffect(() => {
    if (!guest) {
      setSignedInOnce(null);
      return undefined;
    }
    let active = true;
    void readMemory().then((next) => {
      if (active) setSignedInOnce(next.signedInOnce === true);
    });
    return () => {
      active = false;
    };
  }, [guest]);

  if (!guest) return false;
  return signedInOnce === null ? null : !signedInOnce;
}

export function GuestWelcomeCards() {
  const chrome = useSessionAppChrome();
  const live = chrome.features.welcome_v2 === "live";
  const { isAuthed, ready } = useAuthGuardSession();
  const [memory, setMemory] = useState<GuestWelcomeMemory | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);

  useEffect(() => {
    if (!live || !ready) return undefined;
    if (isAuthed) {
      void rememberMemory({ signedInOnce: true });
      return undefined;
    }
    let active = true;
    void readMemory().then((next) => {
      if (active) setMemory(next);
    });
    return () => {
      active = false;
    };
  }, [isAuthed, live, ready]);

  // Nothing until the device memory is read. "New here?" is not here: it sits
  // in the cashback strip's slot above the launcher (HomeCashbackSummary).
  if (!live || !ready || isAuthed || memory === null) return null;
  if (memory.howDismissed === true) return null;

  return (
    <View style={styles.stack} testID="home-v2-guest-welcome">
      <HowCashbackWorksCard
        onDismiss={() => {
          setMemory((previous) => ({ ...(previous ?? {}), howDismissed: true }));
          void rememberMemory({ howDismissed: true });
        }}
        onOpen={() => {
          // A second tap that reaches the card before the sheet covers it is
          // not a second replay: onboarding_started counts once per open.
          if (sheetOpen) return;
          trackHowCashbackWorksReplay();
          setSheetOpen(true);
        }}
      />
      <HowYouEarnSheet onClose={() => setSheetOpen(false)} visible={sheetOpen} />
    </View>
  );
}

/** "New here?", in Home's cashback slot for a guest who has never signed in. */
export function GuestNewHereCard() {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const router = useRouter();
  // One sign-in screen per tap: a double tap would stack two /login screens.
  const guardTap = useTapGuard();
  const tone = getServiceTone(colors, "shop");
  const { style: entrance } = useSessionEntrance("home-v2:guest-new-here", 0, "rise");
  return (
    <Animated.View style={entrance}>
      <SurfaceCard style={styles.card} testID="home-v2-guest-new-here">
        <View style={styles.row}>
          <View style={[styles.plate, { backgroundColor: tone.tint }]}>
            <Sparkles color={tone.fg} size={22} weight="fill" />
          </View>
          <View style={styles.copy}>
            <Text style={[styles.eyebrow, { color: tone.fg }]}>{tc("New here?")}</Text>
            <Text style={[styles.title, { color: surfaces.inkStrong }]}>
              {tc("Earn cashback on your first order")}
            </Text>
          </View>
        </View>
        <Pressable
          accessibilityLabel={tc("Sign up free")}
          accessibilityRole="button"
          onPress={() => guardTap(() => router.push(GUEST_WELCOME_SIGN_UP_HREF as never))}
          style={[styles.cta, { backgroundColor: colors.primarySoft }]}
          testID="home-v2-guest-sign-up"
        >
          <Text style={[styles.ctaLabel, { color: colors.accent }]}>{tc("Sign up free")}</Text>
        </Pressable>
      </SurfaceCard>
    </Animated.View>
  );
}

function HowCashbackWorksCard({
  onOpen,
  onDismiss,
}: {
  readonly onOpen: () => void;
  readonly onDismiss: () => void;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const tone = getServiceTone(colors, "gototrack");
  const { style: entrance } = useSessionEntrance("home-v2:guest-how", 1, "rise");
  return (
    <Animated.View style={entrance}>
      <SurfaceCard style={[styles.card, styles.howCard]} testID="home-v2-guest-how">
        <Pressable
          accessibilityHint={tc("Three steps from tap to cashback.")}
          accessibilityLabel={tc("How cashback works")}
          accessibilityRole="button"
          onPress={onOpen}
          style={styles.howMain}
          testID="home-v2-guest-how-open"
        >
          {/*
            Owner, 2026-09-30: a compact one-line strip like "Sign in to see
            your cashback". The subtitle stays as the accessibility hint.
          */}
          <View style={[styles.howPlate, { backgroundColor: tone.tint }]}>
            <CircleHelp color={tone.fg} size={16} weight="fill" />
          </View>
          <Text
            numberOfLines={1}
            style={[styles.howTitle, { color: surfaces.inkStrong }]}
          >
            {tc("How cashback works")}
          </Text>
          <ChevronRight color={colors.muted} size={16} />
        </Pressable>
        <Pressable
          accessibilityLabel={tc("Hide this card")}
          accessibilityRole="button"
          hitSlop={8}
          onPress={onDismiss}
          style={styles.dismiss}
          testID="home-v2-guest-how-hide"
        >
          <X color={colors.muted} size={18} />
        </Pressable>
      </SurfaceCard>
    </Animated.View>
  );
}

/**
 * The W2 replay: Welcome's own "How you earn" timeline on a sheet, with the
 * market's rails line (or none) and the "Why is it free?" note. Opened from
 * Home's "How cashback works" card and from Account > Help.
 */
export function HowYouEarnSheet({
  visible,
  onClose,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const market = useCatalogCountry();
  const reducedMotion = useReducedMotion();
  // A guest may not have answered analytics consent yet; the OS consent alert
  // waits while this sheet is open instead of landing on top of it.
  useConsentPromptBlocker(visible);
  if (!visible) return null;
  // A dApp Store build names no crypto rail (#2998).
  const railsLine = payoutRailsLine(
    presentedPayoutRails(payoutRailsForMarket(market), {
      dappStore: isDappStoreBuild(),
    }),
  );
  const title = tc(WELCOME_HOW_IT_WORKS_TITLE);
  return (
    <Modal
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
      transparent
      visible
    >
      <View style={styles.sheetRoot}>
        <Pressable
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          onPress={onClose}
          style={[styles.scrim, { backgroundColor: surfaces.scrim }]}
          testID="home-v2-guest-how-scrim"
        />
        <View
          {...({ role: "dialog" } as const)}
          accessibilityLabel={title}
          accessibilityViewIsModal
          style={[
            styles.sheet,
            {
              backgroundColor: colors.card,
              borderColor: surfaces.borderSubtle,
              borderWidth: colors.isDark ? 1 : 0,
            },
          ]}
          testID="home-v2-guest-how-sheet"
        >
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.grabber, { backgroundColor: colors.border }]}
          />
          <Text accessibilityRole="header" style={[styles.sheetTitle, { color: surfaces.inkStrong }]}>
            {title}
          </Text>
          <OnboardingHowItWorksArt
            active
            colors={{ text: colors.ink, ring: colors.card, rule: surfaces.borderSubtle }}
            railsLine={railsLine}
            reducedMotion={reducedMotion}
            testID="home-v2-guest-how-steps"
          />
          <View style={[styles.freeNote, { backgroundColor: colors.fieldMuted }]}>
            <Text style={[styles.freeTitle, { color: colors.ink }]}>{tc(WELCOME_FREE_NOTE.title)}</Text>
            <Text style={[styles.caption, { color: colors.muted }]}>{tc(WELCOME_FREE_NOTE.body)}</Text>
          </View>
          <Pressable
            accessibilityLabel={tc("Close")}
            accessibilityRole="button"
            onPress={onClose}
            style={[styles.close, { borderColor: colors.border }]}
            testID="home-v2-guest-how-close"
          >
            <Text style={[styles.ctaLabel, { color: colors.ink }]}>{tc("Close")}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const PLATE = 44;

const styles = StyleSheet.create({
  stack: {
    gap: v2Space.sm,
    paddingHorizontal: v2Space.gutter,
  },
  card: {
    gap: v2Space.sm,
    padding: v2Space.md,
  },
  howCard: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 0,
    paddingLeft: v2Space.sm,
    paddingRight: 0,
  },
  howPlate: {
    width: 32,
    height: 32,
    borderRadius: v2Shape.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  howTitle: {
    ...v2Type.body,
    flex: 1,
    fontWeight: "700",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
  },
  howMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
    minHeight: 44,
  },
  plate: {
    width: PLATE,
    height: PLATE,
    borderRadius: v2Shape.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: {
    flex: 1,
    gap: 2,
  },
  eyebrow: {
    ...v2Type.label,
  },
  title: {
    ...v2Type.title,
  },
  body: {
    ...v2Type.body,
  },
  caption: {
    ...v2Type.caption,
  },
  cta: {
    minHeight: 44,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: v2Space.md,
  },
  ctaLabel: {
    ...v2Type.title,
    textAlign: "center",
  },
  dismiss: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetRoot: {
    flex: 1,
    justifyContent: "flex-end",
  },
  scrim: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  sheet: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 640,
    gap: v2Space.md,
    paddingTop: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
    paddingBottom: v2Space.xl,
    borderTopLeftRadius: v2Shape.sheet,
    borderTopRightRadius: v2Shape.sheet,
  },
  grabber: {
    alignSelf: "center",
    width: 36,
    height: 4,
    borderRadius: v2Shape.pill,
  },
  sheetTitle: {
    ...v2Type.section,
  },
  freeNote: {
    gap: v2Space.xxs,
    padding: v2Space.sm,
    borderRadius: v2Shape.card,
  },
  freeTitle: {
    ...v2Type.label,
  },
  close: {
    minHeight: 48,
    borderRadius: v2Shape.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
