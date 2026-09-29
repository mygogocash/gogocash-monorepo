import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { ListRowV2 } from "@mobile/components/v2/ListRowV2";
import { serviceIcon } from "@mobile/components/v2/serviceIcons";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import {
  HOME_SERVICE_SLOTS,
  type CustomerServiceEntry,
} from "@mobile/navigation/customerServiceRegistry";
import { Text } from "@mobile/theme/AppText";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Minus,
  Plus,
  type IconComponent,
} from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  v2Shape,
  v2Space,
  v2StatusTone,
  v2Surfaces,
  v2Type,
} from "@mobile/theme/v2Tokens";

import {
  canPinMoreServices,
  canUnpinService,
  serviceLabel,
  type Translate,
} from "@mobile/screens/v2/services/serviceDirectory";

/*
 * "Your services" edit mode (Gojek "Edit" on All services). No drag: every
 * reorder is a Move up / Move down button, which works the same with a
 * finger, a keyboard, Switch Control and a screen reader. Nothing animates
 * on reorder, so Reduce Motion has nothing to snap.
 */

type ControlTone = "neutral" | "add" | "remove";

function EditControl({
  label,
  hint,
  icon: Icon,
  tone,
  disabled,
  onPress,
  testID,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly icon: IconComponent;
  readonly tone: ControlTone;
  readonly disabled: boolean;
  readonly onPress: () => void;
  readonly testID: string;
}) {
  const { colors } = useTheme();
  const danger = v2StatusTone(colors, "danger");
  const plate =
    tone === "remove"
      ? danger.tint
      : tone === "add"
        ? colors.primarySoft
        : colors.fieldMuted;
  const ink =
    tone === "remove"
      ? danger.fg
      : tone === "add"
        ? colors.accentSoft
        : v2Surfaces(colors).inkStrong;
  return (
    <SpringPressable
      accessibilityHint={hint}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      contentStyle={[
        styles.control,
        { backgroundColor: plate },
        disabled ? styles.controlDisabled : null,
      ]}
      disabled={disabled}
      onPress={onPress}
      pressScale={motion.scale.tabIconPress}
      testID={testID}
    >
      <Icon color={ink} size={20} weight="bold" />
    </SpringPressable>
  );
}

/**
 * A card of service rows split by hairlines inset past the row icon: the
 * grouped lists on All services and the pinned list in edit mode.
 */
export function ServiceRowsCard({
  children,
  testID,
}: {
  readonly children: ReactNode;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const divider = [
    styles.divider,
    { backgroundColor: v2Surfaces(colors).borderSubtle },
  ];
  return (
    <SurfaceCard style={styles.card} testID={testID}>
      {Children.toArray(children).map((row, index) => (
        <Fragment
          key={isValidElement(row) && row.key != null ? row.key : index}
        >
          {index > 0 ? <View style={divider} /> : null}
          {row}
        </Fragment>
      ))}
    </SurfaceCard>
  );
}

/** The pinned list: one row per Home service, in Home's order. */
export function YourServicesEditList({
  pinned,
  tc,
  onMove,
  onRemove,
}: {
  readonly pinned: readonly CustomerServiceEntry[];
  readonly tc: Translate;
  readonly onMove: (
    service: CustomerServiceEntry,
    direction: "up" | "down",
  ) => void;
  readonly onRemove: (service: CustomerServiceEntry) => void;
}) {
  const { colors } = useTheme();
  const ids = pinned.map((service) => service.id);
  const removable = canUnpinService(ids);
  const full = !canPinMoreServices(ids);
  return (
    <>
      <ServiceRowsCard testID="services-v2-edit-list">
        {pinned.map((service, index) => {
          const label = serviceLabel(service, tc);
          return (
            <ListRowV2
              icon={serviceIcon(service.id)}
              key={service.id}
              testID={`services-v2-edit-row-${service.id}`}
              title={label}
              tone={service.state === "comingSoon" ? "more" : service.id}
              trailing={
                <View style={styles.controls}>
                  <EditControl
                    disabled={index === 0}
                    icon={ChevronUp}
                    label={tc("Move {service} up", { service: label })}
                    onPress={() => onMove(service, "up")}
                    testID={`services-v2-move-up-${service.id}`}
                    tone="neutral"
                  />
                  <EditControl
                    disabled={index === pinned.length - 1}
                    icon={ChevronDown}
                    label={tc("Move {service} down", { service: label })}
                    onPress={() => onMove(service, "down")}
                    testID={`services-v2-move-down-${service.id}`}
                    tone="neutral"
                  />
                  <EditControl
                    disabled={!removable}
                    hint={
                      removable ? undefined : tc("Keep at least one service")
                    }
                    icon={Minus}
                    label={tc("Remove {service} from your services", {
                      service: label,
                    })}
                    onPress={() => onRemove(service)}
                    testID={`services-v2-remove-${service.id}`}
                    tone="remove"
                  />
                </View>
              }
            />
          );
        })}
      </ServiceRowsCard>
      {full ? (
        <Text
          style={[styles.note, { color: colors.muted }]}
          testID="services-v2-limit"
        >
          {tc("You can pin up to {count} services", {
            count: HOME_SERVICE_SLOTS,
          })}
        </Text>
      ) : null}
      {removable ? null : (
        <Text
          style={[styles.note, { color: colors.muted }]}
          testID="services-v2-keep-one"
        >
          {tc("Keep at least one service")}
        </Text>
      )}
    </>
  );
}

/**
 * Trailing control for a row in the grouped lists while editing: Add for an
 * eligible service not on Home, a check for one already there, nothing for a
 * service that can never be pinned (GoGoPass).
 */
export function YourServicesAddControl({
  service,
  pinned,
  pinnable,
  full,
  limitNote,
  tc,
  onAdd,
}: {
  readonly service: CustomerServiceEntry;
  readonly pinned: boolean;
  readonly pinnable: boolean;
  readonly full: boolean;
  readonly limitNote: string;
  readonly tc: Translate;
  readonly onAdd: (service: CustomerServiceEntry) => void;
}) {
  const { colors } = useTheme();
  const label = serviceLabel(service, tc);
  if (pinned) {
    return (
      <View
        accessibilityLabel={tc("{service}, in your services", {
          service: label,
        })}
        accessible
        style={styles.pinnedMark}
        testID={`services-v2-pinned-${service.id}`}
      >
        <Check color={colors.accentSoft} size={20} weight="bold" />
      </View>
    );
  }
  if (!pinnable) return null;
  return (
    <EditControl
      disabled={full}
      hint={full ? limitNote : undefined}
      icon={Plus}
      label={tc("Add {service} to your services", { service: label })}
      onPress={() => onAdd(service)}
      testID={`services-v2-add-${service.id}`}
      tone="add"
    />
  );
}

/** Text button under the pinned list; inert while Home already shows the default. */
export function YourServicesResetButton({
  disabled,
  label,
  onPress,
}: {
  readonly disabled: boolean;
  readonly label: string;
  readonly onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      contentStyle={[
        styles.reset,
        { borderColor: v2Surfaces(colors).borderSubtle },
        disabled ? styles.controlDisabled : null,
      ]}
      disabled={disabled}
      onPress={onPress}
      pressScale={motion.scale.subtlePress}
      style={styles.resetOuter}
      testID="services-v2-reset"
    >
      <Text style={[styles.resetText, { color: colors.accentSoft }]}>
        {label}
      </Text>
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingHorizontal: v2Space.md,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 52,
  },
  controls: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xxs,
  },
  control: {
    width: 44,
    height: 44,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  controlDisabled: {
    opacity: 0.4,
  },
  pinnedMark: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  note: {
    ...v2Type.caption,
  },
  resetOuter: {
    alignSelf: "flex-start",
  },
  reset: {
    minHeight: 44,
    paddingHorizontal: v2Space.md,
    borderRadius: v2Shape.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  resetText: {
    ...v2Type.label,
  },
});
