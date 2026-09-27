import { Fragment, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { FeatureBetaBadge } from "@mobile/components/FeatureBetaBadge";
import { ListRowV2 } from "@mobile/components/v2/ListRowV2";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  BadgeCheck,
  Bell,
  BookOpen,
  ChevronRight,
  CircleHelp,
  ExternalLink,
  FileQuestion,
  FileText,
  Globe2,
  Landmark,
  LogOut,
  MessageCircle,
  ReceiptText,
  Search,
  Settings,
  Sparkles,
  Star,
  Trash,
  Trophy,
  UserRound,
  type IconComponent,
} from "@mobile/theme/icons";
import { v2Surfaces } from "@mobile/theme/v2Tokens";

import { ME_V2_GROUP_TITLES, type MeV2Group, type MeV2IconId, type MeV2Row } from "./meV2Model";

const ICONS: Record<MeV2IconId, IconComponent> = {
  activity: Bell,
  ageVerification: BadgeCheck,
  chat: MessageCircle,
  connect: Globe2,
  faq: CircleHelp,
  gototrack: Search,
  helpCenter: BookOpen,
  legal: FileText,
  membership: Sparkles,
  missingOrders: FileQuestion,
  person: UserRound,
  quest: Trophy,
  rating: Star,
  settings: Settings,
  spend: ReceiptText,
  withdrawMethod: Landmark,
};

/** Row inset so the hairline starts under the label: 16 + 40 plate + 12 gap. */
const DIVIDER_INSET = 68;

/*
 * Grouped settings (Gojek "Account / General" sections inside Truecaller-style
 * inset cards). Rows come from resolveMeV2Menu, i.e. the SAME filtered lists
 * the legacy profile renders — hidden stays hidden, nothing is shown disabled.
 * Each row carries its category hue plate; labels stay ink (colour finds, text
 * confirms). Beta badges come from app-chrome, exactly as legacy.
 */
export function MeSettingsGroups({
  groups,
  isBeta,
  languageLabel,
  onOpen,
  onOpenHowCashbackWorks,
  wrap,
}: {
  readonly groups: readonly MeV2Group[];
  readonly isBeta: (href: string) => boolean;
  /** Current language, shown as the Account Setting row's value. */
  readonly languageLabel: string;
  readonly onOpen: (row: MeV2Row) => void;
  /**
   * Welcome 2.0: the "How cashback works" replay, last in Help & privacy. It
   * opens a sheet, not a route, so it is not a menu row. Absent = no row.
   */
  readonly onOpenHowCashbackWorks?: () => void;
  /** Lets the page give the first groups its entrance; identity otherwise. */
  readonly wrap?: (index: number, node: ReactNode) => ReactNode;
}) {
  const tc = useCopy();
  return (
    <>
      {groups.map((group, index) => {
        const howRow =
          group.id === "help" && onOpenHowCashbackWorks ? (
            <ListRowV2
              accessibilityLabel={tc("How cashback works")}
              icon={CircleHelp}
              key="how-cashback-works"
              onPress={onOpenHowCashbackWorks}
              style={styles.rowInset}
              testID="me-v2-row-how-cashback-works"
              title={tc("How cashback works")}
              tone="gototrack"
              trailing={<RowTrailing beta={false} external={false} meta="" />}
            />
          ) : null;
        const node = (
          <MeSettingsSection key={group.id} testID={`me-v2-group-${group.id}`} title={tc(ME_V2_GROUP_TITLES[group.id])}>
            {[...group.rows.map((row) => {
              const beta = isBeta(row.href);
              const meta = row.href === "/language" ? languageLabel : "";
              const label = tc(row.label);
              return (
                <ListRowV2
                  accessibilityLabel={[label, meta, beta ? tc("Beta") : ""].filter(Boolean).join(", ")}
                  icon={ICONS[row.icon]}
                  key={row.key}
                  onPress={() => onOpen(row)}
                  style={styles.rowInset}
                  testID={`me-v2-row-${row.href}`}
                  title={label}
                  tone={row.tone}
                  trailing={<RowTrailing beta={beta} external={row.external} meta={meta} />}
                />
              );
            }), howRow]}
          </MeSettingsSection>
        );
        return <Fragment key={group.id}>{wrap ? wrap(index, node) : node}</Fragment>;
      })}
    </>
  );
}

/** Manage account: Log out (existing confirm flow) and account deletion. */
export function MeManageAccountGroup({
  onDeleteAccount,
  onLogOut,
}: {
  readonly onDeleteAccount: () => void;
  readonly onLogOut: () => void;
}) {
  const tc = useCopy();
  return (
    <MeSettingsSection testID="me-v2-group-manage" title={tc("Manage account")}>
      <ListRowV2
        accessibilityLabel={tc("Log out")}
        icon={LogOut}
        onPress={onLogOut}
        style={styles.rowInset}
        subtitle={tc("Sign out of GoGoCash on this device")}
        testID="me-v2-row-logout"
        title={tc("Log out")}
        tone="more"
      />
      <ListRowV2
        accessibilityLabel={tc("Delete account")}
        destructive
        icon={Trash}
        onPress={onDeleteAccount}
        style={styles.rowInset}
        subtitle={tc("Removes your personal data after a 30-day grace period")}
        testID="me-v2-row-delete-account"
        title={tc("Delete account")}
        tone="more"
      />
    </MeSettingsSection>
  );
}

function MeSettingsSection({
  children,
  testID,
  title,
}: {
  readonly children: ReactNode;
  readonly testID: string;
  readonly title: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const rows = Array.isArray(children) ? children.filter(Boolean) : [children];
  return (
    <View style={styles.section} testID={testID}>
      <SectionHeaderV2 title={title} />
      <SurfaceCard style={styles.card}>
        {rows.map((row, index) => (
          <Fragment key={index}>
            {index > 0 ? (
              <View style={[styles.divider, { backgroundColor: surfaces.borderSubtle }]} />
            ) : null}
            {row}
          </Fragment>
        ))}
      </SurfaceCard>
    </View>
  );
}

function RowTrailing({
  beta,
  external,
  meta,
}: {
  readonly beta: boolean;
  readonly external: boolean;
  readonly meta: string;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.trailing}>
      {meta ? (
        <Text numberOfLines={1} style={[styles.meta, { color: colors.muted }]}>
          {meta}
        </Text>
      ) : null}
      {beta ? <FeatureBetaBadge /> : null}
      {external ? (
        <ExternalLink color={colors.muted} size={16} />
      ) : (
        <ChevronRight color={colors.muted} size={16} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 12,
  },
  card: {
    overflow: "hidden",
  },
  rowInset: {
    paddingHorizontal: 16,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: DIVIDER_INSET,
  },
  trailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: "45%",
  },
  meta: {
    fontSize: 13,
    lineHeight: 18,
    flexShrink: 1,
  },
});
