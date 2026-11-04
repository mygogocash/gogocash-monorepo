import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, PanResponder, ScrollView, StyleSheet, View, type AccessibilityActionEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GUIDE_SERVICE_SOON_ICON, GuideServiceTile, guideServiceIcon } from "@mobile/design/guide/GuideServiceTile";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, GUIDE_ROUND, GUIDE_SHADOW, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import type { CustomerServiceEntry } from "@mobile/navigation/customerServiceRegistry";
import { ArrowLeft, List, Minus, PencilLine, Plus, type IconComponent } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import {
  REORDER_HOLD_MS,
  REORDER_LIFT_SCALE,
  clampDragOffset,
  dropOffset,
  isHoldBroken,
  reorderActionNames,
  reorderTargetIndex,
  restingRowShift,
  rowHeights,
} from "./servicesReorder";

export type ServicesGuideItem = { readonly label: string; readonly rate: string | null; readonly service: CustomerServiceEntry };
export type ServicesGuideGroup = { readonly id: string; readonly items: readonly ServicesGuideItem[]; readonly title: string };

/** Home's seven, in Home's order, and the rest a member may pin. */
export type ServicesGuideEdit = {
  readonly canReset: boolean;
  readonly canRemove: boolean;
  readonly full: boolean;
  readonly limitNote: string;
  readonly onAdd: (service: CustomerServiceEntry) => void;
  /** One slot up or down: a screen reader's Move up / Move down on a row. */
  readonly onMove: (service: CustomerServiceEntry, direction: "up" | "down") => void;
  /** A held row dragged and dropped into slot `to` of "Your services". */
  readonly onMoveTo: (service: CustomerServiceEntry, to: number) => void;
  readonly onRemove: (service: CustomerServiceEntry) => void;
  readonly onReset: () => void;
  readonly others: readonly ServicesGuideItem[];
  readonly pinned: readonly ServicesGuideItem[];
  readonly slots: number;
};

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
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  // A lifted row owns the finger: the page holds still until the drop.
  const [dragging, setDragging] = useState(false);
  return (
    <View style={styles.root} testID="guide-services-screen">
      <ScrollView
        contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 40, paddingTop: insets.top + 16 }]}
        scrollEnabled={!dragging}
        showsVerticalScrollIndicator={false}
        testID="guide-services-scroll"
      >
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
            <EditHome edit={edit} onDragActiveChange={setDragging} />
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
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <MotionPressable hoverLift={false} accessibilityLabel={label} accessibilityRole="button" onPress={onPress} style={styles.pillHit}>
      <View style={styles.pill}>
        {Icon ? <Icon color={g.green} size={16} /> : null}
        <GText bold color={g.green} size={14}>
          {label}
        </GText>
      </View>
    </MotionPressable>
  );
}

function EditHome({ edit, onDragActiveChange }: { edit: ServicesGuideEdit; onDragActiveChange: (active: boolean) => void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={styles.sections} testID="guide-services-editing">
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <GText accessibilityRole="header" bold size={16}>
            {tc("Your services")}
          </GText>
          <GText color={g.ink3} size={12}>
            {`${edit.pinned.length}/${edit.slots}`}
          </GText>
        </View>
        <GText color={g.ink2} size={14}>
          {tc("Add, remove or reorder the services on Home")}
        </GText>
        <PinnedServices
          canRemove={edit.canRemove}
          items={edit.pinned}
          onDragActiveChange={onDragActiveChange}
          onMove={edit.onMove}
          onMoveTo={edit.onMoveTo}
          onRemove={edit.onRemove}
        />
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
                  disc={g.tint}
                  hint={edit.full ? edit.limitNote : undefined}
                  icon={Plus}
                  iconColor={g.green}
                  label={tc("Add {service} to your services", { service: item.label })}
                  onPress={() => edit.onAdd(item.service)}
                />
              </EditRow>
            ))}
          </View>
          <GText color={g.ink3} size={12}>
            {edit.limitNote}
          </GText>
        </View>
      ) : null}
      <MotionPressable
        hoverLift={false}
        accessibilityLabel={tc("Reset to default")}
        accessibilityRole="button"
        accessibilityState={{ disabled: !edit.canReset }}
        disabled={!edit.canReset}
        onPress={edit.onReset}
        style={styles.reset}
      >
        <GText color={edit.canReset ? g.ink2 : g.ink3} size={14} style={styles.underline}>
          {tc("Reset to default")}
        </GText>
      </MotionPressable>
    </View>
  );
}

/** The service's 40 Tint circle; a service coming soon sits on Surface with a grey icon. */
function ServiceDisc({ service }: { service: CustomerServiceEntry }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const soon = service.state === "comingSoon";
  const Icon = guideServiceIcon(service.id);
  return (
    <View style={[styles.disc, { backgroundColor: soon ? g.surface : g.tint }]}>
      <Icon color={soon ? GUIDE_SERVICE_SOON_ICON : g.green} size={20} />
    </View>
  );
}

/** One edit row: the service's 40 Tint circle and 16 words, its buttons at the end. */
function EditRow({ children, item, last }: { children: ReactNode; item: ServicesGuideItem; last: boolean }) {
  const styles = useGuideStyles(createStyles);
  return (
    <View style={[styles.row, last ? null : styles.rowLine]}>
      <ServiceDisc service={item.service} />
      <GText numberOfLines={2} size={16} style={styles.rowLabel}>
        {item.label}
      </GText>
      <View style={styles.rowEnd}>{children}</View>
    </View>
  );
}

/** Every offset a drag moves, made afresh after each drop that saves (`generation` keys the rows). */
type RowMotion = {
  readonly drag: Animated.Value;
  readonly generation: number;
  readonly lift: Animated.Value;
  readonly shifts: Map<string, Animated.Value>;
};
type DragSession = { dropping: boolean; readonly from: number; readonly id: string; to: number };
type RowGesture = { readonly drop: () => void; readonly lift: (id: string) => boolean; readonly move: (dy: number) => void };

function rowMotion(generation: number): RowMotion {
  return { drag: new Animated.Value(0), generation, lift: new Animated.Value(0), shifts: new Map() };
}

function shiftOf(rows: RowMotion, id: string): Animated.Value {
  let shift = rows.shifts.get(id);
  if (!shift) {
    shift = new Animated.Value(0);
    rows.shifts.set(id, shift);
  }
  return shift;
}

/** The JS driver throughout: the finger moves these on the JS thread, and a drop resets them in one go. */
function glide(value: Animated.Value, toValue: number): Animated.CompositeAnimation {
  return Animated.timing(value, { duration: motion.duration.fast, easing: motion.easing.out, toValue, useNativeDriver: false });
}

/**
 * "Your services" (owner, 2026-10-18: hold the icon and reorganize). Press and hold a
 * row — its icon, name or grip — and it lifts; drag it and the others slide out of its
 * way; let go and Home is saved in the new order, through the same edit path as Add and
 * Remove. A screen reader moves a row with Move up / Move down instead. With Reduce
 * Motion the row does not grow and every move is instant.
 */
function PinnedServices({
  canRemove,
  items,
  onDragActiveChange,
  onMove,
  onMoveTo,
  onRemove,
}: {
  canRemove: boolean;
  items: readonly ServicesGuideItem[];
  onDragActiveChange: (active: boolean) => void;
  onMove: ServicesGuideEdit["onMove"];
  onMoveTo: ServicesGuideEdit["onMoveTo"];
  onRemove: ServicesGuideEdit["onRemove"];
}) {
  const styles = useGuideStyles(createStyles);
  const reduced = useReducedMotion();
  const [rows, setRows] = useState(() => rowMotion(0));
  const [activeId, setActiveId] = useState<string | null>(null);
  const heights = useRef(new Map<string, number>());
  const session = useRef<DragSession | null>(null);
  /** What the gesture reads when it fires: the rows and callbacks of the latest render. */
  const latest = useRef({ items, onDragActiveChange, onMoveTo, reduced, rows });
  latest.current = { items, onDragActiveChange, onMoveTo, reduced, rows };

  const [gesture] = useState<RowGesture>(() => {
    const measured = () => rowHeights(latest.current.items.map((item) => heights.current.get(item.service.id)));
    return {
      lift(id) {
        const { items: list, onDragActiveChange: report, reduced: still, rows: now } = latest.current;
        const from = list.findIndex((item) => item.service.id === id);
        // One row at a time, and nothing to reorder in a list of one.
        if (session.current || from < 0 || list.length < 2) return false;
        session.current = { dropping: false, from, id, to: from };
        now.drag.setValue(0);
        setActiveId(id);
        report(true);
        playHaptic("dragLift");
        if (!still) glide(now.lift, 1).start();
        return true;
      },
      move(dy) {
        const drag = session.current;
        if (!drag || drag.dropping) return;
        const { items: list, reduced: still, rows: now } = latest.current;
        const sizes = measured();
        const offset = clampDragOffset(drag.from, dy, sizes);
        now.drag.setValue(offset);
        const to = reorderTargetIndex(drag.from, offset, sizes);
        if (to === drag.to) return;
        drag.to = to;
        list.forEach((item, index) => {
          if (index === drag.from) return;
          const shift = shiftOf(now, item.service.id);
          const toValue = restingRowShift(index, drag.from, to, sizes[drag.from]);
          if (still) shift.setValue(toValue);
          else glide(shift, toValue).start();
        });
        playHaptic("dragStep");
      },
      drop() {
        const drag = session.current;
        if (!drag || drag.dropping) return;
        drag.dropping = true;
        const { reduced: still, rows: now } = latest.current;
        const landing = dropOffset(drag.from, drag.to, measured());
        const land = () => {
          // Edit closed mid-drop: nothing to finish.
          if (session.current !== drag) return;
          session.current = null;
          const { items: list, onDragActiveChange: report, onMoveTo: save } = latest.current;
          const moved = list.find((item) => item.service.id === drag.id);
          setActiveId(null);
          report(false);
          if (!moved || drag.to === drag.from) return;
          // The rows mount again in the saved order with every offset at 0, in the same render.
          setRows((current) => rowMotion(current.generation + 1));
          save(moved.service, drag.to);
        };
        if (still) {
          now.lift.setValue(0);
          now.drag.setValue(landing);
          land();
          return;
        }
        Animated.parallel([glide(now.drag, landing), glide(now.lift, 0)]).start(land);
      },
    };
  });

  // Edit closed while a row is lifted: the page scrolls again and nothing is saved.
  useEffect(
    () => () => {
      if (!session.current) return;
      session.current = null;
      latest.current.onDragActiveChange(false);
    },
    [],
  );

  const last = items.length - 1;
  return (
    <View style={styles.pinnedCard} testID="guide-services-pinned">
      {items.map((item, index) => (
        <PinnedRow
          active={activeId === item.service.id}
          canRemove={canRemove}
          count={items.length}
          gesture={gesture}
          index={index}
          item={item}
          key={`${item.service.id}:${rows.generation}`}
          last={index === last}
          onMeasure={(id, height) => heights.current.set(id, height)}
          onMove={onMove}
          onRemove={onRemove}
          rows={rows}
        />
      ))}
    </View>
  );
}

/**
 * A row of "Your services". The whole row is the press-and-hold target; until it
 * lifts, a moving finger is a scroll and the page takes it. The remove button keeps
 * its own taps.
 */
function PinnedRow({
  active,
  canRemove,
  count,
  gesture,
  index,
  item,
  last,
  onMeasure,
  onMove,
  onRemove,
  rows,
}: {
  active: boolean;
  canRemove: boolean;
  count: number;
  gesture: RowGesture;
  index: number;
  item: ServicesGuideItem;
  last: boolean;
  onMeasure: (id: string, height: number) => void;
  onMove: ServicesGuideEdit["onMove"];
  onRemove: ServicesGuideEdit["onRemove"];
  rows: RowMotion;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const id = item.service.id;
  const live = useRef({ count, gesture, id });
  live.current = { count, gesture, id };

  const [hold] = useState(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lifted = false;
    let lastDy = 0;
    let liftDy = 0;
    const cancel = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const end = () => {
      cancel();
      if (!lifted) return;
      lifted = false;
      live.current.gesture.drop();
    };
    const responder = PanResponder.create({
      // The remove button answers its own taps first; anywhere else on the row starts a hold.
      onStartShouldSetPanResponder: () => live.current.count > 1,
      onPanResponderGrant: () => {
        cancel();
        lifted = false;
        lastDy = 0;
        timer = setTimeout(() => {
          timer = null;
          lifted = live.current.gesture.lift(live.current.id);
          // The few dp travelled while holding are not part of the drag.
          liftDy = lastDy;
        }, REORDER_HOLD_MS);
      },
      onPanResponderMove: (_event, state) => {
        lastDy = state.dy;
        if (lifted) live.current.gesture.move(state.dy - liftDy);
        else if (isHoldBroken(state.dx, state.dy)) cancel();
      },
      onPanResponderRelease: end,
      onPanResponderTerminate: end,
      // Before the lift a scroll may take the touch; after it the row keeps it.
      onPanResponderTerminationRequest: () => !lifted,
      // Android: the page stays free to take a scroll until the row lifts.
      onShouldBlockNativeResponder: () => false,
    });
    return { cancel, responder };
  });
  useEffect(() => hold.cancel, [hold]);

  const scale = useMemo(() => rows.lift.interpolate({ inputRange: [0, 1], outputRange: [1, REORDER_LIFT_SCALE] }), [rows.lift]);
  const shift = shiftOf(rows, id);
  const actions = reorderActionNames(index, count).map((name) => ({ label: name === "moveUp" ? tc("Move up") : tc("Move down"), name }));
  const onAccessibilityAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === "moveUp") onMove(item.service, "up");
    if (event.nativeEvent.actionName === "moveDown") onMove(item.service, "down");
  };

  return (
    <Animated.View
      {...hold.responder.panHandlers}
      onLayout={(event) => onMeasure(id, event.nativeEvent.layout.height)}
      style={[
        styles.row,
        last ? null : styles.rowLine,
        active ? styles.rowLifted : null,
        { transform: [{ translateY: active ? rows.drag : shift }, { scale: active ? scale : 1 }] },
      ]}
      testID={`guide-services-pinned-${id}`}
    >
      <View accessibilityActions={actions} accessibilityLabel={item.label} accessible onAccessibilityAction={onAccessibilityAction} style={styles.rowMain}>
        <ServiceDisc service={item.service} />
        <GText numberOfLines={2} size={16} style={styles.rowLabel}>
          {item.label}
        </GText>
        <View style={styles.grip} testID="guide-services-grip">
          <List color={g.ink3} size={20} />
        </View>
      </View>
      <IconButton
        disabled={!canRemove}
        disc={g.redBg}
        hint={canRemove ? undefined : tc("Keep at least one service")}
        icon={Minus}
        iconColor={g.red}
        label={tc("Remove {service} from your services", { service: item.label })}
        onPress={() => onRemove(item.service)}
      />
    </Animated.View>
  );
}

/** A 44 icon button; Remove and Add put the icon on a 28 circle. Off = the strong line grey. */
function IconButton({
  disabled,
  disc,
  hint,
  icon: Icon,
  iconColor,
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
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  // Off: the guide's strong line grey.
  const glyph = <Icon color={disabled ? g.lineStrong : (iconColor ?? g.ink2)} size={disc ? 16 : 20} />;
  return (
    <MotionPressable hoverLift={false} accessibilityHint={hint} accessibilityLabel={label} accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={styles.iconButton}>
      {disc ? <View style={[styles.smallDisc, { backgroundColor: disabled ? g.surface : disc }]}>{glyph}</View> : glyph}
    </MotionPressable>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    card: { borderColor: g.line, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
    disc: { alignItems: "center", borderRadius: GUIDE_ROUND, flexShrink: 0, height: 40, justifyContent: "center", width: 40 },
    grid: { flexDirection: "row", flexWrap: "wrap", paddingTop: 8, rowGap: 16 },
    /** The ≡ grip: a sign that the row can be held and dragged, not a button. */
    grip: { alignItems: "center", flexShrink: 0, height: 44, justifyContent: "center", width: 32 },
    iconButton: { alignItems: "center", height: 44, justifyContent: "center", width: 44 },
    page: { paddingHorizontal: GUIDE_EDGE },
    pill: { alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, flexDirection: "row", gap: 6, minHeight: 36, paddingHorizontal: 14, paddingVertical: 8 },
    pillHit: { justifyContent: "center", minHeight: 44 },
    /** As `card`, without the clip, so a lifted row's shadow and growth are not cut off (the rows draw no fill). */
    pinnedCard: { borderColor: g.line, borderRadius: 16, borderWidth: 1 },
    reset: { alignItems: "center", alignSelf: "center", justifyContent: "center", minHeight: 44 },
    root: { backgroundColor: g.page, flex: 1 },
    row: { alignItems: "center", flexDirection: "row", gap: 8, minHeight: 56, paddingLeft: 16, paddingRight: 4, paddingVertical: 6 },
    rowEnd: { alignItems: "center", flexDirection: "row", flexShrink: 0, gap: 4 },
    rowLabel: { flex: 1, minWidth: 0 },
    /** A lifted row: White over the rows it passes, the guide's Button shadow, above them all. */
    rowLifted: { backgroundColor: g.card, borderBottomColor: "transparent", borderRadius: 12, zIndex: 1, ...GUIDE_SHADOW.button },
    rowLine: { borderBottomColor: g.line, borderBottomWidth: 1 },
    rowMain: { alignItems: "center", alignSelf: "stretch", flex: 1, flexDirection: "row", gap: 8, minWidth: 0 },
    section: { gap: 12 },
    sectionHead: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", minHeight: 24 },
    sections: { gap: 32 },
    side: { flex: 1, flexDirection: "row", minWidth: 44 },
    sideEnd: { justifyContent: "flex-end" },
    smallDisc: { alignItems: "center", borderRadius: GUIDE_ROUND, height: 28, justifyContent: "center", width: 28 },
    topBar: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", marginBottom: 24 },
    underline: { textDecorationLine: "underline" },
  });
