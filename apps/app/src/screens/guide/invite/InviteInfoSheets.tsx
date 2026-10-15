import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";

import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { feedbackCopy } from "@mobile/referral/NameInviterCard";
import { NAME_INVITER_COPY } from "@mobile/referral/nameInviterCopy";
import { REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT } from "@mobile/referral/referralRewardCards";
import { TextInput } from "@mobile/theme/AppText";
import { Check, ChevronDown, ChevronUp, HelpCircle } from "@mobile/theme/icons";

import type { InviteCodeEntry } from "./InviteGuide";
import { INVITE_GUIDE_COPY as COPY } from "./inviteGuideCopy";

/** A numbered step: 28 Tint circle with a 14 Bold Green text number, 16 Bold title over a 14 Ink 2 line. */
function Step({ line, number, title }: { line: string; number: number; title: string }) {
  return (
    <View style={{ alignItems: "flex-start", flexDirection: "row", gap: 12 }}>
      <View style={{ alignItems: "center", backgroundColor: GUIDE.tint, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 28, justifyContent: "center", width: 28 }}>
        <GText bold color={GUIDE.greenText} size={14}>
          {number}
        </GText>
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <GText bold size={16}>
          {title}
        </GText>
        <GText color={GUIDE.ink2} size={14}>
          {line}
        </GText>
      </View>
    </View>
  );
}

/** "วิธีชวนเพื่อนง่ายๆ" pop-up: three steps 20 apart, then Understood. */
export function InviteStepsSheet({ onClose, percent }: { onClose(): void; percent: number | null }) {
  const tc = useCopy();
  const limit = REFERRAL_BONUS_FRIEND_PURCHASE_LIMIT;
  return (
    <GuideSheet centerTitle gap={0} headGap={8} onClose={onClose} testID="invite-guide-steps" title={tc(COPY.stepsRow)} visible>
      <View style={{ gap: 20, paddingTop: 16 }}>
        <Step line={tc(COPY.step1Line)} number={1} title={tc(COPY.step1)} />
        <Step line={tc(COPY.step2Line)} number={2} title={tc(COPY.step2)} />
        {/* The live percent only: with none payable, the step promises nothing. */}
        {percent !== null ? <Step line={tc(COPY.step3Line, { limit })} number={3} title={tc(COPY.step3, { percent })} /> : null}
      </View>
      <GuideButton label={tc(COPY.understood)} onPress={onClose} style={{ marginTop: 32 }} />
    </GuideSheet>
  );
}

/** "คำถามที่พบบ่อย" pop-up: today's questions in one Line-edged card, the first one open. */
export function InviteFaqSheet({ items, onClose }: { items: ReadonlyArray<{ question: string; answer: string }>; onClose(): void }) {
  const tc = useCopy();
  const [open, setOpen] = useState<number | null>(0);
  return (
    <GuideSheet centerTitle gap={0} headGap={8} onClose={onClose} testID="invite-guide-faq" title={tc(COPY.faqRow)} visible>
      <ScrollView showsVerticalScrollIndicator={false} style={{ marginTop: 16, maxHeight: 520 }}>
        <View style={{ borderColor: GUIDE.line, borderRadius: 16, borderWidth: 1, marginBottom: 24, overflow: "hidden" }}>
          {items.map((item, index) => {
            const expanded = open === index;
            const Caret = expanded ? ChevronUp : ChevronDown;
            return (
              <View
                key={item.question}
                style={{ borderBottomColor: GUIDE.line, borderBottomWidth: index === items.length - 1 ? 0 : 1, paddingHorizontal: 16, paddingVertical: 12 }}
              >
                <Pressable
                  accessibilityLabel={tc(item.question)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded }}
                  aria-expanded={expanded}
                  onPress={() => setOpen(expanded ? null : index)}
                  style={{ alignItems: "center", flexDirection: "row", gap: 12, minHeight: 24 }}
                >
                  <HelpCircle color={GUIDE.greenText} size={20} />
                  <GText size={16} style={{ flex: 1 }}>
                    {tc(item.question)}
                  </GText>
                  <Caret color={GUIDE.ink2} size={16} />
                </Pressable>
                {expanded ? (
                  <GText color={GUIDE.ink2} size={14} style={{ paddingLeft: 32, paddingTop: 8 }}>
                    {tc(item.answer)}
                  </GText>
                ) : null}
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
export function InviteCodeSheet({ entry, onClose }: { entry: InviteCodeEntry; onClose(): void }) {
  const tc = useCopy();
  const lookupLine =
    entry.lookup === "checking"
      ? { color: GUIDE.ink3, text: tc(NAME_INVITER_COPY.checking) }
      : entry.lookup === "found" && entry.inviterName
        ? { color: GUIDE.greenText, text: tc(NAME_INVITER_COPY.found, { name: entry.inviterName }) }
        : entry.lookup === "missed" && !entry.feedback
          ? { color: GUIDE.red, text: tc(NAME_INVITER_COPY.missed) }
          : null;
  const answer = entry.feedback
    ? tc(feedbackCopy(entry.feedback), { name: entry.feedback.kind === "success" ? (entry.feedback.inviterName ?? "") : "" })
    : null;
  return (
    <GuideSheet centerTitle gap={0} headGap={8} onClose={onClose} testID="invite-guide-code" title={tc(COPY.codeRow)} visible>
      {entry.done ? (
        <View style={{ gap: 32, paddingTop: 16 }}>
          <View style={{ alignItems: "flex-start", flexDirection: "row", gap: 8 }}>
            {entry.feedback?.kind === "success" ? <Check color={GUIDE.greenText} size={20} /> : null}
            <GText size={16} style={{ flex: 1 }}>
              {answer}
            </GText>
          </View>
          <GuideButton label={tc(COPY.understood)} onPress={onClose} />
        </View>
      ) : (
        <View style={{ gap: 12, paddingTop: 16 }}>
          <GText color={GUIDE.ink2} size={14}>
            {tc(NAME_INVITER_COPY.body)}
          </GText>
          <View style={{ gap: 6 }}>
            <GText color={GUIDE.ink3} size={12}>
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
              placeholderTextColor={GUIDE.ink3}
              returnKeyType="done"
              style={{
                backgroundColor: GUIDE.surface,
                borderColor: lookupLine?.color === GUIDE.red || entry.feedback?.kind === "retry" ? GUIDE.red : GUIDE.surface,
                borderRadius: 12,
                borderWidth: 1,
                color: GUIDE.ink,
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
              {entry.lookup === "checking" ? <ActivityIndicator color={GUIDE.ink3} size="small" /> : null}
              <GText color={lookupLine.color} size={14}>
                {lookupLine.text}
              </GText>
            </View>
          ) : null}
          {entry.feedback?.kind === "retry" && answer ? (
            <GText color={GUIDE.red} size={14}>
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
