import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { GuideSection } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, guideButtonWords, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import type { RatingRowHref, RatingViewModel } from "@mobile/rating/mapRatingToViewModel";
import { RATING_ROW_POINTS_TEMPLATE, fillRowPoints, fillRowSubLabel } from "@mobile/rating/ratingCopy";
import { Check, CheckCircle, CircleUserRound, Mail, Phone, ReceiptText, ShoppingBag, Star, type IconComponent } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { SCORE_GUIDE_COPY as COPY } from "./scoreGuideCopy";
import { ScoreTag } from "./ScoreGuideLevels";
import { scoreTodoAction, scoreTodoProgress } from "./scoreGuideModel";

/** Row label → its icon; the labels are the view model's byte-exact English keys. */
const ROW_ICON: Readonly<Record<string, IconComponent>> = {
  "10+ transactions": ReceiptText,
  "Email verified": Mail,
  "Monthly spend ≥ ฿3,000": ShoppingBag,
  "Phone verified": Phone,
  "Profile complete": CircleUserRound,
};

type TodoRow = RatingViewModel["todoRows"][number];
type DoneRow = RatingViewModel["completeRows"][number];

/** Quest task row (way 1): mint disc, Bold title, points + this month's figure, a bar, its own green button. */
function TodoItem({ last, onGo, row }: { last: boolean; onGo: (href: RatingRowHref) => void; row: TodoRow }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const Icon = ROW_ICON[row.label] ?? Star;
  const progress = scoreTodoProgress(row);
  const action = tc(scoreTodoAction(row.href));
  return (
    <View style={[styles.row, last ? null : styles.rowEdge]}>
      <View style={[styles.disc, styles.discTint]}>
        <Icon color={g.green} size={20} />
      </View>
      <View style={styles.middle}>
        <GText bold size={14}>
          {tc(row.label)}
        </GText>
        <View style={styles.second}>
          <ScoreTag words={fillRowPoints(tc(RATING_ROW_POINTS_TEMPLATE), row.pointsValue)} />
          {row.subLabelTemplate !== undefined && row.subLabelValue !== undefined ? (
            <GText color={g.ink2} size={12}>
              {fillRowSubLabel(tc(row.subLabelTemplate), row.subLabelValue)}
            </GText>
          ) : null}
        </View>
        {progress !== null ? (
          <View style={styles.track}>
            <View style={[styles.fill, { width: `${Math.round(progress * 100)}%` }]} />
          </View>
        ) : null}
      </View>
      <MotionPressable
        hoverLift={false}
        accessibilityLabel={action}
        accessibilityRole="link"
        hitSlop={{ bottom: 6, top: 6 }}
        onPress={() => onGo(row.href)}
        pressedTint={g.greenPressed}
        style={styles.go}
      >
        <GText bold color={g.white} size={14} style={guideButtonWords()}>
          {action}
        </GText>
      </MotionPressable>
    </View>
  );
}

/** Quest done row: everything grey, the button turned into the Surface "Got it" label. */
function DoneItem({ last, row }: { last: boolean; row: DoneRow }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={[styles.row, last ? null : styles.rowEdge]}>
      <View style={[styles.disc, styles.discGrey]}>
        <Check color={g.ink3} size={20} />
      </View>
      <View style={styles.middle}>
        <GText color={g.ink2} size={14}>
          {tc(row.label)}
        </GText>
        <GText color={g.ink3} size={12}>
          {fillRowPoints(tc(RATING_ROW_POINTS_TEMPLATE), row.pointsValue)}
        </GText>
      </View>
      <View style={styles.got}>
        <CheckCircle color={g.ink3} size={16} />
        <GText bold color={g.ink3} size={14}>
          {tc(COPY.gotIt)}
        </GText>
      </View>
    </View>
  );
}

/** Earn tab, way 1 (owner, 2026-10-16): to-do rows with green buttons, then the done rows in grey. */
export function ScoreEarnTab({ onGo, view }: { onGo: (href: RatingRowHref) => void; view: RatingViewModel }) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  return (
    <View style={styles.sections}>
      {view.todoRows.length > 0 ? (
        <GuideSection testID="score-guide-todo" title={tc(COPY.todo)}>
          <View style={styles.list}>
            {view.todoRows.map((row, index) => (
              <TodoItem key={row.label} last={index === view.todoRows.length - 1} onGo={onGo} row={row} />
            ))}
          </View>
        </GuideSection>
      ) : null}
      {view.completeRows.length > 0 ? (
        <GuideSection testID="score-guide-done" title={tc(COPY.done)}>
          <View style={styles.list}>
            {view.completeRows.map((row, index) => (
              <DoneItem key={row.label} last={index === view.completeRows.length - 1} row={row} />
            ))}
          </View>
        </GuideSection>
      ) : null}
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    disc: { alignItems: "center", borderRadius: GUIDE_ROUND, flexShrink: 0, height: 40, justifyContent: "center", width: 40 },
    discGrey: { backgroundColor: g.surface },
    discTint: { backgroundColor: g.tint },
    fill: { backgroundColor: g.green, borderRadius: GUIDE_ROUND, height: 4 },
    go: { alignItems: "center", backgroundColor: g.button, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 32, justifyContent: "center", paddingHorizontal: 16 },
    got: { alignItems: "center", backgroundColor: g.surface, borderRadius: GUIDE_ROUND, flexDirection: "row", flexShrink: 0, gap: 4, height: 32, paddingHorizontal: 12 },
    list: { borderColor: g.line, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
    middle: { flex: 1, gap: 4, minWidth: 0 },
    row: { alignItems: "center", flexDirection: "row", gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
    rowEdge: { borderBottomColor: g.line, borderBottomWidth: 1 },
    second: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 8 },
    sections: { gap: 24 },
    track: { backgroundColor: g.line, borderRadius: GUIDE_ROUND, height: 4, marginTop: 4, overflow: "hidden" },
  });
