import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GUIDE_SERVICE_SOON_ICON, GuideServiceTile, guideServiceIcon } from "@mobile/design/guide/GuideServiceTile";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_EDGE, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import type { CustomerServiceEntry } from "@mobile/navigation/customerServiceRegistry";
import { ArrowLeft, ChevronDown, ChevronUp, Minus, PencilLine, Plus, type IconComponent } from "@mobile/theme/icons";

export type ServicesGuideItem = { readonly label: string; readonly rate: string | null; readonly service: CustomerServiceEntry };
export type ServicesGuideGroup = { readonly id: string; readonly items: readonly ServicesGuideItem[]; readonly title: string };

/** Home's seven, in Home's order, and the rest a member may pin. */
export type ServicesGuideEdit = {
  readonly canReset: boolean;
  readonly canRemove: boolean;
  readonly full: boolean;
  readonly limitNote: string;
  readonly onAdd: (service: CustomerServiceEntry) => void;
  readonly onMove: (service: CustomerServiceEntry, direction: "up" | "down") => void;
  readonly onRemove: (service: CustomerServiceEntry) => void;
  readonly onReset: () => void;
  readonly others: readonly ServicesGuideItem[];
  readonly pinned: readonly ServicesGuideItem[];
  readonly slots: number;
};

/** A control that is off: the guide's strong line grey. */
const OFF = GUIDE.lineStrong;

/**
 * All services from the design guide (owner, 2026-10-12: layout A). Every service as
 * Home's own tile, grouped; "Edit" picks and orders the seven on Home. Back arrow,
 * no bottom bar, as All shops.
 */
export function ServicesGuide({
  canEdit,
  edit,
  editing,
  groups,
  onBack,
  onOpen,
  onToggleEdit,
}: {
  canEdit: boolean;
  edit: ServicesGuideEdit;
  editing: boolean;
  groups: readonly ServicesGuideGroup[];
  onBack: () => void;
  onOpen: (service: CustomerServiceEntry) => void;
  onToggleEdit: () => void;
}) {
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  return (
    <View style={styles.root} testID="guide-services-screen">
      <ScrollView contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 40, paddingTop: insets.top + 16 }]} showsVerticalScrollIndicator={false}>
        <View style={styles.topBar}>
          <View style={styles.side}>
            <GuideRoundButton accessibilityLabel={tc("Back")} icon={ArrowLeft} onPress={onBack} />
          </View>
          <GText accessibilityRole="header" bold size={16}>
            {tc("All services")}
          </GText>
          <View style={[styles.side, styles.sideEnd]}>
            {canEdit ? <PillButton icon={editing ? undefined : PencilLine} label={tc(editing ? "Done" : "Edit")} onPress={onToggleEdit} /> : null}
          </View>
        </View>
        <View style={styles.sections}>
          {editing ? (
            <EditHome edit={edit} />
          ) : (
            groups.map((group) => (
              <View key={group.id} style={styles.section}>
                <GText accessibilityRole="header" bold size={16}>
                  {group.title}
                </GText>
                <View style={styles.grid} testID={`guide-services-group-${group.id}`}>
                  {group.items.map((item) => (
                    <GuideServiceTile key={item.service.id} label={item.label} lines={2} onPress={() => onOpen(item.service)} rate={item.rate} service={item.service} />
                  ))}
                </View>
              </View>
            ))
          )}
        </View>
      </ScrollView>
    </View>
  );
}

/** Edit / Done: a Tint pill, 14 Bold Green words, the touch area kept at 44. */
function PillButton({ icon: Icon, label, onPress }: { icon?: IconComponent; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityLabel={label} accessibilityRole="button" onPress={onPress} style={styles.pillHit}>
      <View style={styles.pill}>
        {Icon ? <Icon color={GUIDE.greenText} size={16} /> : null}
        <GText bold color={GUIDE.greenText} size={14}>
          {label}
        </GText>
      </View>
    </Pressable>
  );
}

function EditHome({ edit }: { edit: ServicesGuideEdit }) {
  const tc = useCopy();
  const last = edit.pinned.length - 1;
  return (
    <View style={styles.sections} testID="guide-services-editing">
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <GText accessibilityRole="header" bold size={16}>
            {tc("Your services")}
          </GText>
          <GText color={GUIDE.ink3} size={12}>
            {`${edit.pinned.length}/${edit.slots}`}
          </GText>
        </View>
        <GText color={GUIDE.ink2} size={14}>
          {tc("Add, remove or reorder the services on Home")}
        </GText>
        <View style={styles.card}>
          {edit.pinned.map((item, index) => (
            <EditRow item={item} key={item.service.id} last={index === last}>
              <IconButton disabled={index === 0} icon={ChevronUp} label={tc("Move {service} up", { service: item.label })} onPress={() => edit.onMove(item.service, "up")} />
              <IconButton disabled={index === last} icon={ChevronDown} label={tc("Move {service} down", { service: item.label })} onPress={() => edit.onMove(item.service, "down")} />
              <IconButton
                disabled={!edit.canRemove}
                disc={GUIDE.redBg}
                hint={edit.canRemove ? undefined : tc("Keep at least one service")}
                icon={Minus}
                iconColor={GUIDE.red}
                label={tc("Remove {service} from your services", { service: item.label })}
                onPress={() => edit.onRemove(item.service)}
              />
            </EditRow>
          ))}
        </View>
      </View>
      {edit.others.length > 0 ? (
        <View style={styles.section}>
          <GText accessibilityRole="header" bold size={16}>
            {tc("Other services")}
          </GText>
          <View style={styles.card}>
            {edit.others.map((item, index) => (
              <EditRow item={item} key={item.service.id} last={index === edit.others.length - 1}>
                <IconButton
                  disabled={edit.full}
                  disc={GUIDE.tint}
                  hint={edit.full ? edit.limitNote : undefined}
                  icon={Plus}
                  iconColor={GUIDE.green}
                  label={tc("Add {service} to your services", { service: item.label })}
                  onPress={() => edit.onAdd(item.service)}
                />
              </EditRow>
            ))}
          </View>
          <GText color={GUIDE.ink3} size={12}>
            {edit.limitNote}
          </GText>
        </View>
      ) : null}
      <Pressable
        accessibilityLabel={tc("Reset to default")}
        accessibilityRole="button"
        accessibilityState={{ disabled: !edit.canReset }}
        disabled={!edit.canReset}
        onPress={edit.onReset}
        style={styles.reset}
      >
        <GText color={edit.canReset ? GUIDE.ink2 : GUIDE.ink3} size={14} style={styles.underline}>
          {tc("Reset to default")}
        </GText>
      </Pressable>
    </View>
  );
}

/** One edit row: the service's 40 Tint circle and 16 words, its buttons at the end. */
function EditRow({ children, item, last }: { children: ReactNode; item: ServicesGuideItem; last: boolean }) {
  const soon = item.service.state === "comingSoon";
  const Icon = guideServiceIcon(item.service.id);
  return (
    <View style={[styles.row, last ? null : styles.rowLine]}>
      <View style={[styles.disc, { backgroundColor: soon ? GUIDE.surface : GUIDE.tint }]}>
        <Icon color={soon ? GUIDE_SERVICE_SOON_ICON : GUIDE.green} size={20} />
      </View>
      <GText numberOfLines={2} size={16} style={styles.rowLabel}>
        {item.label}
      </GText>
      <View style={styles.rowEnd}>{children}</View>
    </View>
  );
}

/** A 44 icon button; Remove and Add put the icon on a 28 circle. Off = the strong line grey. */
function IconButton({
  disabled,
  disc,
  hint,
  icon: Icon,
  iconColor = GUIDE.ink2,
  label,
  onPress,
}: {
  disabled: boolean;
  disc?: string;
  /** Why a turned-off button is off, as the v2 page says it. */
  hint?: string;
  icon: IconComponent;
  iconColor?: string;
  label: string;
  onPress: () => void;
}) {
  const glyph = <Icon color={disabled ? OFF : iconColor} size={disc ? 16 : 20} />;
  return (
    <Pressable accessibilityHint={hint} accessibilityLabel={label} accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={styles.iconButton}>
      {disc ? <View style={[styles.smallDisc, { backgroundColor: disabled ? GUIDE.surface : disc }]}>{glyph}</View> : glyph}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderColor: GUIDE.line, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  disc: { alignItems: "center", borderRadius: GUIDE_ROUND, flexShrink: 0, height: 40, justifyContent: "center", width: 40 },
  grid: { flexDirection: "row", flexWrap: "wrap", paddingTop: 8, rowGap: 16 },
  iconButton: { alignItems: "center", height: 44, justifyContent: "center", width: 44 },
  page: { paddingHorizontal: GUIDE_EDGE },
  pill: { alignItems: "center", backgroundColor: GUIDE.tint, borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 6, minHeight: 36, paddingHorizontal: 14, paddingVertical: 8 },
  pillHit: { justifyContent: "center", minHeight: 44 },
  reset: { alignItems: "center", alignSelf: "center", justifyContent: "center", minHeight: 44 },
  root: { backgroundColor: GUIDE.white, flex: 1 },
  row: { alignItems: "center", flexDirection: "row", gap: 8, minHeight: 56, paddingLeft: 16, paddingRight: 4, paddingVertical: 6 },
  rowEnd: { alignItems: "center", flexDirection: "row", flexShrink: 0, gap: 4 },
  rowLabel: { flex: 1, minWidth: 0 },
  rowLine: { borderBottomColor: GUIDE.line, borderBottomWidth: 1 },
  section: { gap: 12 },
  sectionHead: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", minHeight: 24 },
  sections: { gap: 32 },
  side: { flex: 1, flexDirection: "row", minWidth: 44 },
  sideEnd: { justifyContent: "flex-end" },
  smallDisc: { alignItems: "center", borderRadius: GUIDE_ROUND, height: 28, justifyContent: "center", width: 28 },
  topBar: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", marginBottom: 24 },
  underline: { textDecorationLine: "underline" },
});
