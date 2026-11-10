import { useState } from "react";
import { ActivityIndicator, ScrollView, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { GuideChevron, GuideCollapse } from "@mobile/design/guide/GuideCollapse";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import type { InviteAnswerBonus } from "@mobile/api/referralProgramme";
import type { CustomerFaqItem } from "@mobile/components/CustomerFaqAccordion";
import { useCopy } from "@mobile/i18n/useCopy";
import { feedbackCopy } from "@mobile/referral/NameInviterCard";
import { NAME_INVITER_COPY } from "@mobile/referral/nameInviterCopy";
import { REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT } from "@mobile/referral/referralRewardCards";
import { TextInput } from "@mobile/theme/AppText";
import { Check, HelpCircle } from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";

import type { InviteCodeEntry } from "./InviteGuide";
import { INVITE_GUIDE_COPY as COPY } from "./inviteGuideCopy";

/** A numbered step: 28 Tint circle with a 14 Bold Green text number, 16 Bold title over a 14 Ink 2 line. */
function Step({ line, number, title }: { line: string; number: number; title: string }) {
  const g = useGuide();
  return (
    <View style={{ alignItems: "flex-start", flexDirection: "row", gap: 12 }}>
      <View style={{ alignItems: "center", backgroundColor: g.tint, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 28, justifyContent: "center", width: 28 }}>
        <GText bold color={g.greenText} size={14}>
          {number}
        </GText>
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <GText bold size={16}>
          {title}
        </GText>
        <GText color={g.ink2} size={14}>
          {line}
        </GText>
      </View>
    </View>
  );
}

/** "วิธีชวนเพื่อนง่ายๆ" pop-up: three steps 20 apart, then Understood. */
export function InviteStepsSheet({
  limit = REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT,
  onClose,
  percent,
}: {
  /** The live purchase ceiling (#2598); the shipped default when absent. */
  limit?: number;
  onClose(): void;
  percent: number | null;
}) {
  const tc = useCopy();
  return (
    <GuideSheet centerTitle gap={0} headGap={8} onClose={onClose} testID="invite-guide-steps" title={tc(COPY.stepsRow)} visible>
      <View style={{ gap: 20, paddingTop: 16 }}>
        <Step line={tc(COPY.step1Line)} number={1} title={tc(COPY.step1)} />
        <Step line={tc(COPY.step2Line)} number={2} title={tc(COPY.step2)} />
        {/* The live percent only: with none payable, the step promises nothing. */}
        {percent !== null ? <Step line={tc(COPY.step3Line, { limit })} number={3} title={tc(COPY.step3, { percent })} /> : null}
      </View>
      {/* Closing a sheet is silent (motion.haptic), so no press either. */}
      <GuideButton haptic={undefined} label={tc(COPY.understood)} onPress={onClose} style={{ marginTop: 32 }} />
    </GuideSheet>
  );
}

/** "คำถามที่พบบ่อย" pop-up: today's questions in one Line-edged card, the first one open. */
export function InviteFaqSheet({ items, onClose }: { items: ReadonlyArray<CustomerFaqItem>; onClose(): void }) {
  const g = useGuide();
  const tc = useCopy();
  const [open, setOpen] = useState<number | null>(0);
  return (
    <GuideSheet centerTitle gap={0} headGap={8} onClose={onClose} testID="invite-guide-faq" title={tc(COPY.faqRow)} visible>
      <ScrollView showsVerticalScrollIndicator={false} style={{ marginTop: 16, maxHeight: 520 }}>
        <View style={{ borderColor: g.line, borderRadius: 16, borderWidth: 1, marginBottom: 24, overflow: "hidden" }}>
          {items.map((item, index) => {
            const expanded = open === index;
            return (
              <View
                key={item.question}
                style={{ borderBottomColor: g.line, borderBottomWidth: index === items.length - 1 ? 0 : 1, paddingHorizontal: 16, paddingVertical: 12 }}
              >
                <MotionPressable
                  hoverLift={false}
                  pressScale={motion.scale.subtlePress}
                  accessibilityLabel={tc(item.question)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded }}
                  aria-expanded={expanded}
                  onPress={() => setOpen(expanded ? null : index)}
                  style={{ alignItems: "center", flexDirection: "row", gap: 12, minHeight: 24 }}
                >
                  <HelpCircle color={g.ink} size={20} />
                  <GText size={16} style={{ flex: 1 }}>
                    {tc(item.question)}
                  </GText>
                  <GuideChevron color={g.ink2} open={expanded} size={16} />
                </MotionPressable>
                {/* One answer open at a time: the old one folds away as the new one opens. */}
                <GuideCollapse open={expanded}>
                  <GText color={g.ink2} size={14} style={{ paddingLeft: 32, paddingTop: 8 }}>
                    {tc(item.answer, item.values)}
                  </GText>
                </GuideCollapse>
              </View>
            );
          })}
        </View>
      </ScrollView>
    </GuideSheet>
  );
}

/**
 * "มีรหัสเชิญไหม?" pop-up. Not drawn: the row's own entry, in guide pieces —
 * today's words and today's checks (useNameInviter), Confirm, then the answer.
 */
export function InviteCodeSheet({
  bonus,
  entry,
  onClose,
}: {
  /**
   * What the page knows about the inviter's cash bonus (#3101). The answer follows the
   * member's own sign-up stamp when the API reported it, else the live switch.
   */
  bonus: InviteAnswerBonus;
  entry: InviteCodeEntry;
  onClose(): void;
}) {
  const g = useGuide();
  const tc = useCopy();
  const lookupLine =
    entry.lookup === "checking"
      ? { color: g.ink3, text: tc(NAME_INVITER_COPY.checking) }
      : entry.lookup === "found" && entry.inviterName
        ? { color: g.greenText, text: tc(NAME_INVITER_COPY.found, { name: entry.inviterName }) }
        : entry.lookup === "missed" && !entry.feedback
          ? { color: g.red, text: tc(NAME_INVITER_COPY.missed) }
          : null;
  const answer = entry.feedback
    ? tc(feedbackCopy(entry.feedback, bonus), { name: entry.feedback.kind === "success" ? (entry.feedback.inviterName ?? "") : "" })
    : null;
  return (
    <GuideSheet centerTitle gap={0} headGap={8} onClose={onClose} testID="invite-guide-code" title={tc(COPY.codeRow)} visible>
      {entry.done ? (
        <View style={{ gap: 32, paddingTop: 16 }}>
          <View style={{ alignItems: "flex-start", flexDirection: "row", gap: 8 }}>
            {entry.feedback?.kind === "success" ? <Check color={g.greenText} size={20} /> : null}
            <GText size={16} style={{ flex: 1 }}>
              {answer}
            </GText>
          </View>
          {/* Closing a sheet is silent (motion.haptic), so no press either. */}
          <GuideButton haptic={undefined} label={tc(COPY.understood)} onPress={onClose} />
        </View>
      ) : (
        <View style={{ gap: 12, paddingTop: 16 }}>
          <GText color={g.ink2} size={14}>
            {tc(NAME_INVITER_COPY.body)}
          </GText>
          <View style={{ gap: 6 }}>
            <GText color={g.ink3} size={12}>
              {tc(NAME_INVITER_COPY.label)}
            </GText>
            <TextInput
              accessibilityLabel={tc(NAME_INVITER_COPY.label)}
              autoCapitalize="characters"
              autoCorrect={false}
              editable={!entry.submitting}
              maxLength={256}
              onChangeText={entry.onChangeText}
              onSubmitEditing={entry.confirm}
              placeholder={tc(NAME_INVITER_COPY.label)}
              placeholderTextColor={g.ink3}
              returnKeyType="done"
              style={{
                backgroundColor: g.surface,
                borderColor: lookupLine?.color === g.red || entry.feedback?.kind === "retry" ? g.red : g.surface,
                borderRadius: 12,
                borderWidth: 1,
                color: g.ink,
                fontSize: 16,
                fontWeight: "700",
                height: 48,
                letterSpacing: 2,
                paddingHorizontal: 16,
              }}
              testID="invite-guide-code-input"
              value={entry.typed}
            />
          </View>
          {lookupLine ? (
            <View style={{ alignItems: "center", flexDirection: "row", gap: 8 }}>
              {entry.lookup === "checking" ? <ActivityIndicator color={g.ink3} size="small" /> : null}
              <GText color={lookupLine.color} size={14}>
                {lookupLine.text}
              </GText>
            </View>
          ) : null}
          {entry.feedback?.kind === "retry" && answer ? (
            <GText color={g.red} size={14}>
              {answer}
            </GText>
          ) : null}
          <GuideButton
            disabled={!entry.canConfirm}
            label={tc(NAME_INVITER_COPY.confirm)}
            loading={entry.submitting}
            onPress={entry.confirm}
            style={{ marginTop: 20 }}
          />
        </View>
      )}
    </GuideSheet>
  );
}
