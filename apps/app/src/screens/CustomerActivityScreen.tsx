import { Link } from "expo-router";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { StyleSheet, View } from "react-native";
import type { NotificationActivityItem } from "@gogocash/contracts";

import {
  ACTIVITY_FIXTURE_PAGE,
  ACTIVITY_PAGE_SIZE,
  ACTIVITY_PAGE_SUMMARY_TEMPLATE,
  listNotificationActivity,
  resolveActivityQueryKey,
} from "@mobile/account/activityResource";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { ListPagination } from "@mobile/components/ListPagination";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { getMobileEnv } from "@mobile/config/env";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import {
  Bell as BellIcon,
  ChevronRight as ChevronRightIcon,
  Gift as RewardsIcon,
  ShieldCheck as SecurityIcon,
  WalletCards as MoneyIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

/**
 * Where a member goes to ask about an order that never arrived.
 *
 * Kept OFF the rows on purpose: every event in the catalog describes something
 * that worked, so a `cashback.tracked` row pointing at the claim form would
 * contradict its own sentence. It sits under the list instead, visible whether
 * the list is empty or full — a member with fifty rows and one missing order
 * needs it exactly as much as a member with none.
 */
const MISSING_ORDERS_HREF = "/missing-orders";

const CATEGORY_ICONS = {
  money: MoneyIcon,
  rewards: RewardsIcon,
  security: SecurityIcon,
} as const;

/**
 * This member's own money and account events, newest first.
 *
 * Every row is an event we already notify on — the same catalog, the same copy,
 * rendered by the API so the list, the email and the push cannot drift into
 * three different sentences about one withdrawal. Nothing here is social: there
 * is no other member, no avatar, and no event that is not this member's own.
 *
 * It is deliberately NOT the wallet. The wallet is the baht ledger — every line
 * of money in and out. This is the narrative: what happened, when, and which
 * screen answers the question it raises.
 */
export function CustomerActivityScreen() {
  const styles = useThemedStyles(createActivityStyles);
  const tc = useCopy();
  const locale = useActiveLocale();
  const env = getMobileEnv();
  const [page, setPage] = useState(1);

  /*
   * The session directly, NOT `useCustomerAccountResource({resourceId:
   * "profile"})`. That hook would fetch `/user/profile` on mount purely to hand
   * back an identity it derived from the session it already had — a second
   * request, on the money path, for a value that was never on the wire.
   */
  const session = useMobileSessionSnapshot();
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );

  const enabled =
    env.accountDataSource === "backend" &&
    Boolean(env.apiUrl) &&
    Boolean(requestIdentity) &&
    Boolean(
      requestIdentity &&
        resolveActivityQueryKey(env.apiUrl, requestIdentity)[2] !== "anon",
    );

  const query = useQuery({
    enabled,
    // Keeps the current page on screen while the next loads, so pressing Next
    // does not blank the list and collapse the page height under the thumb.
    placeholderData: (previous) => previous,
    queryFn: () =>
      listNotificationActivity({
        apiUrl: env.apiUrl,
        limit: ACTIVITY_PAGE_SIZE,
        // The screen's language, not the stored one, so a row cannot render in
        // English inside an otherwise Thai page.
        locale,
        page,
        requestIdentity: requestIdentity!,
      }),
    queryKey: requestIdentity
      ? resolveActivityQueryKey(env.apiUrl, requestIdentity, { locale, page })
      : [
          "notification-activity",
          env.apiUrl,
          "anon",
          { locale: "", page: 1 },
        ],
    retry: false,
  });

  // Fixtures mode has no backend to ask, so the screen shows a representative
  // page instead of an empty state it can never leave. Backend mode never
  // reaches this: `enabled` is true there, and a real empty list stays empty.
  const rendered = enabled ? query.data : ACTIVITY_FIXTURE_PAGE;
  const items = rendered?.data ?? [];
  const total = rendered?.total ?? 0;
  const pageCount = Math.max(1, rendered?.totalPages ?? 1);

  return (
    <ProfileSubPageFrame
      onRefresh={() => query.refetch()}
      title={tc("Activity")}
    >
      {query.isPending && enabled ? (
        <CustomerRouteState embedded testID="activity-loading" variant="loading" />
      ) : query.isError ? (
        <CustomerRouteState
          action={{ label: tc("Try again"), onPress: () => void query.refetch() }}
          body={tc("Check your connection and try again.")}
          embedded
          testID="activity-error"
          title={tc("We could not load your activity.")}
          variant="error"
        />
      ) : items.length === 0 ? (
        <CustomerRouteState
          body={tc("Shop with cashback on to see activity here.")}
          embedded
          reason="zero"
          testID="activity-empty"
          title={tc("Nothing yet.")}
          variant="empty"
        />
      ) : (
        <View accessibilityRole="list" style={styles.list}>
          {items.map((item) => (
            <ActivityRow item={item} key={item.id} />
          ))}
        </View>
      )}
      {items.length > 0 && pageCount > 1 ? (
        <ListPagination
          accessibilityLabel={tc("Activity pages")}
          onChangePage={setPage}
          page={page}
          pageCount={pageCount}
          placement="bottom"
          summaryTemplate={ACTIVITY_PAGE_SUMMARY_TEMPLATE}
          testIDPrefix="activity-pagination"
          total={total}
        />
      ) : null}
      <Link asChild href={MISSING_ORDERS_HREF}>
        <MotionPressable
          accessibilityRole="link"
          pressScale={0.98}
          style={styles.helperRow}
          testID="activity-missing-orders-link"
        >
          <Text style={styles.helperText}>{tc("Missing an order?")}</Text>
        </MotionPressable>
      </Link>
    </ProfileSubPageFrame>
  );
}

function ActivityRow({ item }: { item: NotificationActivityItem }) {
  const styles = useThemedStyles(createActivityStyles);
  const { colors } = useTheme();
  const locale = useActiveLocale();
  const Icon = CATEGORY_ICONS[item.category] ?? BellIcon;

  return (
    <Link asChild href={item.path as never}>
      <MotionPressable
        accessibilityRole="link"
        pressScale={0.98}
        style={styles.row}
        testID={`activity-row-${item.eventKey}`}
      >
        <View style={styles.rowIcon}>
          <Icon
            color={colors.primaryDark}
            size={20}
            strokeWidth={typography.iconStrokeWidth}
          />
        </View>
        <View style={styles.rowBody}>
          {/*
           * VERBATIM, both of them. The API already rendered these in the
           * member's language from the same catalog that wrote their email;
           * passing them through `tc()` would look them up by English text, and
           * a server sentence that collides with a catalog entry would render
           * that entry's translation instead — fluent, and about something else.
           */}
          <Text style={styles.rowTitle}>{item.title}</Text>
          {/*
           * NOT clamped. The body is the whole notification — for a rejected
           * withdrawal that is the reason, "your balance has not been reduced",
           * and the reference. Two lines cut it mid-sentence, and none of that
           * text exists anywhere else in the app: /wallet shows a rejected
           * COUNT, not a per-withdrawal reason. The member this screen is for
           * is the one who turned email and push off, so the row is the only
           * place they will ever read it. Rows are variable-height inside the
           * frame's scroller, so nothing depends on a fixed row height.
           */}
          <Text style={styles.rowText}>{item.body}</Text>
          <Text style={styles.rowDate}>
            {formatActivityDate(item.occurredAt, locale)}
          </Text>
        </View>
        <ChevronRightIcon
          color={colors.muted}
          size={18}
          strokeWidth={typography.iconStrokeWidth}
        />
      </MotionPressable>
    </Link>
  );
}

/**
 * The row's date, in the reader's language.
 *
 * Falls back to the raw ISO date rather than to an empty string: a member who
 * can see WHAT happened but not WHEN cannot tell a withdrawal from last March
 * from one from this morning, which is most of what they came to the screen for.
 */
export function formatActivityDate(iso: string, locale: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  try {
    const dateLocale =
      locale === "th" ? "th-TH" : locale === "vi" ? "vi-VN" : "en-GB";
    return parsed.toLocaleDateString(dateLocale, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return iso.slice(0, 10);
  }
}

function createActivityStyles(colors: ThemeColors) {
  return StyleSheet.create({
    list: {
      gap: spacing.sm,
      width: "100%",
    },
    row: {
      alignItems: "center",
      backgroundColor: colors.field,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      padding: spacing.md,
      width: "100%",
    },
    rowIcon: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderRadius: radii.chip,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    rowBody: {
      flex: 1,
      gap: 2,
    },
    rowTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    rowText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
    },
    rowDate: {
      color: colors.placeholder,
      fontFamily: typography.family,
      fontSize: 13,
      marginTop: 2,
    },
    helperRow: {
      alignItems: "center",
      paddingVertical: spacing.sm,
      width: "100%",
    },
    helperText: {
      color: colors.link,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
  });
}
