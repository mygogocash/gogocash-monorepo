import { useRouter } from "expo-router";
import { View } from "react-native";

import { GuideSection, GuideShopNowButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { HOME_TOP_BRANDS_HREF } from "@mobile/screens/home/homeSectionFocus";
import { CircleUserRound, CoinVertical, Info, PlayCircle, SealCheck, Storefront, Trophy, type IconComponent } from "@mobile/theme/icons";

import { QUEST_GUIDE_PRIZE_BANDS, groupNumber } from "./questGuideModel";

/** How tab, the band half: "ช้อป 1 บาท = 1 คะแนน" and the round line with today's dot. */
export function QuestHowBand({ endLabel, progress, startLabel }: { endLabel: string; progress: number; startLabel: string }) {
  const tc = useCopy();
  const at = `${Math.round(progress * 100)}%` as const;
  return (
    <View style={{ alignItems: "center", gap: 16, paddingVertical: 8 }}>
      <GText bold color={GUIDE.white} numberOfLines={1} size={28} style={{ textAlign: "center" }}>
        {tc("Shop 1 baht")}{" "}
        <GText bold color={GUIDE.goldLight} size={28}>
          {tc("= 1 point")}
        </GText>
      </GText>
      <View style={{ alignSelf: "stretch", gap: 8 }}>
        <View style={{ backgroundColor: GUIDE.onBandTrack, borderRadius: GUIDE_ROUND, height: 6 }}>
          <View style={{ backgroundColor: GUIDE.white, borderRadius: GUIDE_ROUND, height: "100%", width: at }} />
          <View
            style={{
              backgroundColor: GUIDE.goldLight,
              borderRadius: GUIDE_ROUND,
              boxShadow: `0px 0px 0px 3px ${GUIDE.onBandRing}`,
              height: 14,
              left: at,
              marginLeft: -7,
              marginTop: -7,
              position: "absolute",
              top: "50%",
              width: 14,
            }}
          />
        </View>
        <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <GText color={GUIDE.onBandWords} size={12}>
            {tc("Starts {date}", { date: startLabel })}
          </GText>
          <GText color={GUIDE.onBandWords} size={12}>
            {tc("Round ends {date}", { date: endLabel })}
          </GText>
        </View>
      </View>
    </View>
  );
}

type WayTag = { label: string; tone: "amber" | "grey" | "green" };
const TAG_COLORS = {
  amber: { bg: GUIDE.amberBg, words: GUIDE.amber },
  green: { bg: GUIDE.tint, words: GUIDE.greenText },
  grey: { bg: GUIDE.surface, words: GUIDE.ink2 },
} as const;

/** One step of the timeline: 44 Tint circle, a dashed Line down to the next step, title + tag, one line under. */
function Way({ icon: Icon, line, tag, title }: { icon: IconComponent; line: string; tag: WayTag; title: string }) {
  const colors = TAG_COLORS[tag.tone];
  return (
    <View style={{ flexDirection: "row", gap: 12, paddingBottom: 20 }}>
      <View style={{ borderColor: GUIDE.line, borderLeftWidth: 2, borderStyle: "dashed", bottom: 0, left: 21, position: "absolute", top: 44 }} />
      <View style={{ alignItems: "center", backgroundColor: GUIDE.tint, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 44, justifyContent: "center", width: 44 }}>
        <Icon color={GUIDE.green} size={24} />
      </View>
      <View style={{ flex: 1, gap: 2, paddingTop: 2 }}>
        <View style={{ alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "space-between" }}>
          <GText bold size={16} style={{ flexShrink: 1 }}>
            {title}
          </GText>
          <View style={{ alignItems: "center", backgroundColor: colors.bg, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 22, justifyContent: "center", paddingHorizontal: 8 }}>
            <GText bold color={colors.words} size={12}>
              {tag.label}
            </GText>
          </View>
        </View>
        <GText color={GUIDE.ink2} size={14}>
          {line}
        </GText>
      </View>
    </View>
  );
}

/** A line of the worked example: what, a quiet note, and the points at a fixed 40 on the right. */
function ExampleLine({ label, note, value }: { label: string; note: string; value: string }) {
  return (
    <View style={{ flexDirection: "row", gap: 8, justifyContent: "space-between", paddingVertical: 8 }}>
      <GText color={GUIDE.ink2} size={14} style={{ flexShrink: 1 }}>
        {label}
      </GText>
      <View style={{ flexDirection: "row", gap: 12 }}>
        <GText color={GUIDE.ink3} size={12}>
          {note}
        </GText>
        <GText bold size={14} style={{ textAlign: "right", width: 40 }}>
          {value}
        </GText>
      </View>
    </View>
  );
}

/** How tab, the sheet half (drawing "Quest how-to"). */
export function QuestHowSheet() {
  const tc = useCopy();
  const router = useRouter();
  const unlimited: WayTag = { label: tc("No limit"), tone: "green" };
  return (
    <>
      <GuideSection title={tc("4 ways to earn points")}>
        <View>
          <Way
            icon={Storefront}
            line={tc("1 point per 1 baht, counted when the brand approves the order")}
            tag={{ label: tc("Every order"), tone: "grey" }}
            title={tc("Shop through GoGoCash")}
          />
          <Way
            icon={SealCheck}
            line={tc("Extra +50 points, once per brand")}
            tag={{ label: tc("Once"), tone: "amber" }}
            title={tc("Shop a listed brand for the first time")}
          />
          <Way icon={PlayCircle} line={tc("+10 points each time")} tag={unlimited} title={tc("Watch ads")} />
          <Way icon={CircleUserRound} line={tc("+50 points per friend")} tag={unlimited} title={tc("Invite friends")} />
          <View style={{ flexDirection: "row", gap: 12 }}>
            <View style={{ alignItems: "center", backgroundColor: GUIDE.amberBg, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 44, justifyContent: "center", width: 44 }}>
              <Trophy color={GUIDE.gold} size={24} weight="fill" />
            </View>
            <View style={{ flex: 1, gap: 2, paddingTop: 2 }}>
              <GText bold size={16}>
                {tc("Finish in the top 10 to win cash")}
              </GText>
              <GText color={GUIDE.ink2} size={14}>
                {tc("When the round ends")}
              </GText>
              <View style={{ backgroundColor: GUIDE.surface, borderRadius: 12, gap: 8, marginTop: 8, padding: 12 }}>
                {QUEST_GUIDE_PRIZE_BANDS.map((band) => (
                  <View key={band.label} style={{ flexDirection: "row", justifyContent: "space-between" }}>
                    <GText color={GUIDE.ink2} size={14}>
                      {tc("Rank {rank}", { rank: band.label })}
                    </GText>
                    <GText bold size={14}>
                      {tc("{amount} baht", { amount: groupNumber(band.prize) })}
                    </GText>
                  </View>
                ))}
              </View>
            </View>
          </View>
        </View>
      </GuideSection>
      <GuideSection title={tc("How points add up")}>
        <View style={{ borderColor: GUIDE.line, borderRadius: 16, borderWidth: 1, padding: 16 }}>
          <ExampleLine label={tc("{brand} order (approved)", { brand: "Shopee" })} note="฿500" value="500" />
          <ExampleLine label={tc("Shop {brand} for the first time", { brand: "Shopee" })} note={tc("Once")} value="+50" />
          <ExampleLine label={tc("Watch ads {count} times", { count: 3 })} note="3 × 10" value="+30" />
          <View style={{ borderTopColor: GUIDE.line, borderTopWidth: 1, flexDirection: "row", justifyContent: "space-between", marginTop: 4, paddingTop: 12 }}>
            <GText bold size={14}>
              {tc("Total")}
            </GText>
            <View style={{ alignItems: "center", flexDirection: "row", gap: 4 }}>
              <CoinVertical color={GUIDE.gold} size={20} weight="fill" />
              <GText bold color={GUIDE.greenText} size={16}>
                {tc("{points} points", { points: 580 })}
              </GText>
            </View>
          </View>
        </View>
      </GuideSection>
      <View style={{ backgroundColor: GUIDE.surface, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12 }}>
        <View style={{ alignItems: "center", flexDirection: "row", gap: 8 }}>
          <Info color={GUIDE.ink} size={16} />
          <GText bold size={14}>
            {tc("Good to know")}
          </GText>
        </View>
        <View style={{ marginTop: 4 }}>
          {[tc("Tasks reset at the start of each month"), tc("Shopping points arrive when the brand approves the order"), tc("Names on the leaderboard are shortened for privacy")].map(
            (note) => (
              <View key={note} style={{ flexDirection: "row", marginTop: 4 }}>
                <GText color={GUIDE.ink} size={16} style={{ paddingRight: 6, textAlign: "right", width: 20 }}>
                  •
                </GText>
                <GText color={GUIDE.ink2} size={14} style={{ flex: 1 }}>
                  {note}
                </GText>
              </View>
            ),
          )}
        </View>
      </View>
      <View style={{ marginTop: 16 }}>
        <GuideShopNowButton label={tc("Shop now")} onPress={() => router.push(HOME_TOP_BRANDS_HREF as never)} />
      </View>
    </>
  );
}
