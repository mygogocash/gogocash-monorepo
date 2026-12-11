import { useState } from "react";
import { ActivityIndicator, Image, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { GuideSearch } from "@mobile/design/guide/GuideBlocks";
import { GuideButton, GuideTextLink } from "@mobile/design/guide/GuideControls";
import { GuideSheet, GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { webLineOfficialFab, webMissingOrdersPage } from "@mobile/design/webDesignParity";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { TextInput } from "@mobile/theme/AppText";
import {
  AlertCircle,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  Clock3,
  ExternalLink,
  Hash,
  ImagePlus,
  Info,
  MessageCircle,
  Plus,
  ShieldCheck,
  ShoppingBag,
  X,
  type IconComponent,
} from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { MissingDateBox } from "./MissingDateBox";
import {
  MissingCard,
  MissingDisc,
  MissingErrors,
  MissingLine,
  MissingPage,
  MissingTextButton,
  missingStyles,
  type MissingSection,
} from "./MissingGuideParts";
import { missingAmount, missingDateFromDmy, missingPhotoTile } from "./missingGuideModel";

export type MissingShopOption = { label: string; live: boolean; offerId: string };
export type MissingPhoto = { id: string; name: string; uri: string };

export type MissingFillGuideProps = {
  onBack(): void;
  onSection(section: MissingSection): void;
  /** False until the signed-in account is known; the form takes no taps before then. */
  ready: boolean;
  shop: string;
  shopOptions: readonly MissingShopOption[];
  shopsStatus: "ready" | "loading" | "error" | "empty";
  onRetryShops(): void;
  onPickShop(option: MissingShopOption): void;
  orderId: string;
  onChangeOrderId(value: string): void;
  amount: string;
  onChangeAmount(value: string): void;
  /** DD-MM-YYYY, as today's form keeps it. */
  purchaseDate: string;
  onChangePurchaseDate(value: string): void;
  note: string;
  onChangeNote(value: string): void;
  photos: {
    /** False where uploads are off: the receipt box is then hidden (owner pick A, 13 Nov 2026). */
    enabled: boolean;
    items: readonly MissingPhoto[];
    max: number;
    onAdd(): void;
    onRemove(id: string): void;
    /** The one file the server refused, its reason already translated. */
    failed: { file: string; reason: string } | null;
  };
  /** Already translated. */
  errors: readonly string[];
  submitting: boolean;
  /** Photos are on their way up: the check pop-up offers Cancel. */
  uploading: boolean;
  onCancelUpload(): void;
  /** Checks the form (and says why not); true opens the check pop-up. */
  onNext(): boolean;
  onSubmit(): void;
};

/** The rules frame's edge (owner asked for the frame to stand out, 2026-10-14). */

/**
 * Missing orders, page 1 as picked (owner, 2026-10-14; photos 3 to a row,
 * 2026-10-15): one rules frame, the claim boxes in the Payout form's style,
 * photos, note, the LINE row, then Next → the check pop-up. Presentation only:
 * every rule and the send stay in CustomerMissingOrdersScreen.
 */
export function MissingFillGuide(props: MissingFillGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const locale = useActiveLocale();
  const [rulesOpen, setRulesOpen] = useState(false);
  const [storesOpen, setStoresOpen] = useState(false);
  // A phone page drawn while a claim sends (the window crossed the desktop line
  // mid-send) opens on the check pop-up, the page's own sending view, so the
  // form under it stays shut until the claim settles.
  const [checkOpen, setCheckOpen] = useState(props.submitting);

  // While the claim is being sent the check pop-up stays: closing it would read as cancelling.
  const closeCheck = () => {
    if (!props.submitting) setCheckOpen(false);
  };

  return (
    <MissingPage
      bottom={
        <>
          {checkOpen ? null : <MissingErrors errors={props.errors} />}
          <GuideButton
            // Next only moves the claim form on to its check pop-up: navigation is silent.
            haptic="navigate"
            label={tc("Next")}
            onPress={() => {
              if (props.onNext()) setCheckOpen(true);
            }}
            testID="missing-guide-next"
          />
        </>
      }
      onBack={props.onBack}
      onSection={props.onSection}
      section="create"
      testID="missing-guide-fill"
    >
      <View style={[styles.form, { pointerEvents: props.ready ? "auto" : "none" }]}>
        <RulesFrame onPress={() => setRulesOpen(true)} />
        <View style={styles.field}>
          <GText bold size={14}>
            {tc("Store or marketplace")}
          </GText>
          <MotionPressable
            hoverLift={false}
            accessibilityLabel={`${tc("Store or marketplace")}, ${props.shop || tc("Choose a store")}`}
            accessibilityRole="button"
            onPress={() => setStoresOpen(true)}
            style={[styles.box, edge(g, Boolean(props.shop))]}
            testID="missing-guide-store"
          >
            <MissingDisc iconSize={16} size={32} />
            <GText color={props.shop ? g.ink : g.ink3} numberOfLines={1} size={16} style={missingStyles.grow}>
              {props.shop || tc("Choose a store")}
            </GText>
            <ChevronDown color={g.ink2} size={20} />
          </MotionPressable>
        </View>
        <View style={[styles.field, styles.gap16]}>
          <GText bold size={14}>
            {tc("Order ID")}
          </GText>
          <InputBox icon={Hash} label={tc("Order ID")} onChangeText={props.onChangeOrderId} placeholder={tc("Enter the order ID")} value={props.orderId} />
          <GText color={g.ink3} size={12} style={styles.helper}>
            {tc(webMissingOrdersPage.sections[0].fields[1].helper)}
          </GText>
        </View>
        <View style={[styles.pair, styles.gap16]}>
          <View style={[styles.field, missingStyles.grow]}>
            <GText bold size={14}>
              {tc("Purchase Amount in THB")}
            </GText>
            <InputBox decimal label={tc("Purchase Amount in THB")} onChangeText={props.onChangeAmount} placeholder="0.00" value={props.amount} />
          </View>
          <View style={[styles.field, missingStyles.grow]}>
            <GText bold size={14}>
              {tc("Purchase Date")}
            </GText>
            <MissingDateBox label={tc("Purchase Date")} onChange={props.onChangePurchaseDate} value={props.purchaseDate} />
          </View>
        </View>
        <Photos photos={props.photos} />
        <View style={[styles.field, styles.gap24]}>
          <GText bold size={14}>
            {tc("Note (Optional)")}
          </GText>
          <View style={[styles.noteBox, edge(g, props.note.length > 0)]}>
            <TextInput
              accessibilityLabel={tc("Note (Optional)")}
              multiline
              onChangeText={props.onChangeNote}
              placeholder={tc("Add anything that helps our support team review the claim.")}
              placeholderTextColor={g.ink3}
              style={[styles.noteInput, { outlineStyle: "none" } as never]}
              value={props.note}
            />
          </View>
        </View>
        <LineRow />
      </View>
      <GuideSheetPresence>{rulesOpen ? <RulesSheet onClose={() => setRulesOpen(false)} /> : null}</GuideSheetPresence>
      <GuideSheetPresence>{storesOpen ? (
        <StoresSheet
          onClose={() => setStoresOpen(false)}
          onPick={(option) => {
            props.onPickShop(option);
            setStoresOpen(false);
          }}
          onRetry={props.onRetryShops}
          options={props.shopOptions}
          selected={props.shop}
          status={props.shopsStatus}
        />
      ) : null}</GuideSheetPresence>
      <GuideSheetPresence>{checkOpen ? (
        <GuideSheet centerTitle onClose={closeCheck} testID="missing-guide-check" title={tc("Check before sending")} visible>
          <MissingCard>
            <View style={styles.checkLines}>
              <MissingLine label={tc("Shop")}>
                <GText size={14}>{props.shop}</GText>
              </MissingLine>
              <MissingLine label={tc("Order ID")}>
                <GText size={14}>{props.orderId.trim()}</GText>
              </MissingLine>
              <MissingLine label={tc("Purchase amount")}>
                <GText size={14}>{missingAmount(Number(props.amount.replace(/,/g, "")) || 0, "THB")}</GText>
              </MissingLine>
              <MissingLine label={tc("Purchase Date")}>
                <GText size={14}>{missingDateFromDmy(props.purchaseDate, locale === "th" ? "th" : locale === "vi" ? "vi" : "en")}</GText>
              </MissingLine>
              {props.photos.enabled || props.note.trim() ? <View style={[missingStyles.divider, { backgroundColor: g.line }]} /> : null}
              {props.photos.enabled ? (
                <MissingLine label={tc("Receipts")}>
                  <GText size={14}>{tc("{count} images", { count: props.photos.items.length })}</GText>
                </MissingLine>
              ) : null}
              {props.note.trim() ? (
                <MissingLine label={tc("Note")}>
                  <GText numberOfLines={1} size={14} style={styles.noteValue}>
                    {props.note.trim()}
                  </GText>
                </MissingLine>
              ) : null}
            </View>
          </MissingCard>
          <View style={[styles.partnerNote, styles.afterCard]}>
            <ShieldCheck color={g.ink3} size={16} />
            <GText color={g.ink2} size={12} style={missingStyles.grow}>
              {tc("The shop's partner checks and decides the result. Follow it on the Under review tab")}
            </GText>
          </View>
          <MissingErrors errors={props.errors} />
          <View style={styles.checkButtons}>
            <GuideButton label={tc("Submit claim")} loading={props.submitting} onPress={props.onSubmit} testID="missing-guide-submit" />
            {props.uploading ? (
              <MissingTextButton label={tc("Cancel")} onPress={props.onCancelUpload} />
            ) : (
              <MissingTextButton disabled={props.submitting} label={tc("Edit")} onPress={closeCheck} />
            )}
          </View>
        </GuideSheet>
      ) : null}</GuideSheetPresence>
    </MissingPage>
  );
}

/** The box edge: green while focused or filled. The caller passes its own palette, so this stays a plain function, not a hook. */
function edge(g: GuidePalette, lit: boolean) {
  return { borderColor: lit ? g.greenText : g.line };
}

/** A 52 box in the approved Payout form's style; the edge turns green while focused or filled. */
function InputBox({
  decimal = false,
  icon: Icon,
  label,
  onChangeText,
  placeholder,
  value,
}: {
  decimal?: boolean;
  icon?: IconComponent;
  label: string;
  onChangeText(value: string): void;
  placeholder: string;
  value: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.box, edge(g, focused || value.length > 0)]}>
      {Icon ? <Icon color={g.ink3} size={20} /> : null}
      <TextInput
        accessibilityLabel={label}
        autoCapitalize="none"
        inputMode={decimal ? "decimal" : "text"}
        keyboardType={decimal ? "decimal-pad" : "default"}
        onBlur={() => setFocused(false)}
        onChangeText={onChangeText}
        onFocus={() => setFocused(true)}
        placeholder={placeholder}
        placeholderTextColor={g.ink3}
        style={[styles.input, { outlineStyle: "none" } as never]}
        value={value}
      />
    </View>
  );
}

/** The one rules entry (owner, 2026-10-14): a tinted frame, white disc, bold title and a green "ดูเงื่อนไข". */
function RulesFrame({ onPress }: { onPress(): void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <MotionPressable
      hoverLift={false}
      accessibilityLabel={`${tc("Before you submit")}, ${tc("See the rules")}`}
      accessibilityRole="button"
      onPress={onPress}
      style={styles.rules}
      testID="missing-guide-rules-frame"
    >
      <MissingDisc background={g.white} color={g.green} icon={Info} />
      <View style={missingStyles.words}>
        <GText bold size={16}>
          {tc("Before you submit")}
        </GText>
        <GText color={g.ink2} size={12}>
          {tc("Report 3 days after purchase, within 85 days")}
        </GText>
      </View>
      <GText bold color={g.greenText} size={14}>
        {tc("See the rules")}
      </GText>
      <ChevronRight color={g.greenText} size={16} />
    </MotionPressable>
  );
}

/** Photos 3 to a row, filling the page (owner, 2026-10-15). */
function Photos({ photos }: { photos: MissingFillGuideProps["photos"] }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const tile = missingPhotoTile(width);
  const size = { height: tile, width: tile };
  const label = (
    <View style={styles.photosHead}>
      <GText bold size={14}>
        {tc("Screenshots or receipts")}
      </GText>
      {photos.enabled ? <GText color={g.ink3} size={12}>{`${photos.items.length}/${photos.max}`}</GText> : null}
    </View>
  );
  // Owner pick A, 13 Nov 2026: hidden while uploads are off; it comes back
  // on its own when uploads go on.
  if (!photos.enabled) return null;
  return (
    <View style={[styles.photos, styles.gap24]}>
      {label}
      <View style={styles.grid}>
        {photos.items.map((photo) => {
          const failed = photos.failed !== null && photos.failed.file === photo.name;
          return (
            <View key={photo.id} style={[styles.tile, size, failed ? styles.tileFailed : null]} testID={`missing-guide-photo-${photo.id}`}>
              {photo.uri ? (
                <Image alt="" resizeMode="cover" source={{ uri: photo.uri }} style={[styles.thumb, size]} />
              ) : (
                <ImagePlus color={g.ink3} size={32} />
              )}
              <MotionPressable
                hoverLift={false}
                accessibilityLabel={tc("Remove image")}
                accessibilityRole="button"
                hitSlop={10}
                onPress={() => photos.onRemove(photo.id)}
                style={styles.remove}
              >
                <X color={g.white} size={12} />
              </MotionPressable>
            </View>
          );
        })}
        {photos.items.length < photos.max ? (
          <MotionPressable hoverLift={false} accessibilityLabel={tc("Add images")} accessibilityRole="button" onPress={photos.onAdd} style={[styles.add, size]}>
            <Plus color={g.greenText} size={20} />
            <GText bold color={g.greenText} size={12}>
              {tc("Add images")}
            </GText>
          </MotionPressable>
        ) : null}
      </View>
      {photos.failed ? (
        <GText color={g.red} size={12} style={styles.underGrid}>
          {`${photos.failed.file}: ${photos.failed.reason}`}
        </GText>
      ) : null}
      <GText color={g.ink3} size={12} style={styles.underGrid}>
        {tc("At least 1 image, up to 5 MB each, e.g. the order confirmation or payment slip")}
      </GText>
    </View>
  );
}

/** Today's LINE support (ContactSupportSection's destination), drawn as the guide's card row. */
function LineRow() {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.subtlePress}
      accessibilityLabel={tc("Chat with us on LINE")}
      accessibilityRole="link"
      onPress={() => openExternalUrl(webLineOfficialFab.href)}
      pressedTint={g.surface}
      style={[styles.lineRow]}
      testID="missing-guide-line"
    >
      <MissingDisc background={g.tint} color={g.green} icon={MessageCircle} weight="fill" />
      <View style={missingStyles.words}>
        <GText size={16}>{tc("Chat with us on LINE")}</GText>
        <GText color={g.ink3} size={12}>
          {tc("Our team will help with your claim")}
        </GText>
      </View>
      <ExternalLink color={g.ink3} size={20} />
    </MotionPressable>
  );
}

function Rule({ icon, sub, title }: { icon: IconComponent; sub: string; title: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={styles.rule}>
      <MissingDisc icon={icon} />
      <View style={missingStyles.words}>
        <GText size={16}>{title}</GText>
        <GText color={g.ink3} size={12}>
          {sub}
        </GText>
      </View>
    </View>
  );
}

function RulesSheet({ onClose }: { onClose(): void }) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  return (
    <GuideSheet centerTitle gap={8} onClose={onClose} testID="missing-guide-rules" title={tc("Before you submit")} visible>
      <Rule icon={CalendarDays} sub={tc("Counted from the purchase date")} title={tc("Send within 85 days of purchase")} />
      <Rule icon={Clock3} sub={tc("Reports before 3 days can't be sent yet")} title={tc("Wait 3 days after purchase to report")} />
      <Rule icon={AlertCircle} sub={tc("Clicks, app downloads and installs earn no cashback")} title={tc("Only completed purchases count")} />
      <Rule icon={ShoppingBag} sub={tc("One visit tracks one order. Start from GoGoCash again before each new order")} title={tc("Start shopping from GoGoCash")} />
      <View style={styles.rulesButton}>
        {/* Closing a sheet is silent (motion.haptic), so no press either. */}
        <GuideButton haptic={undefined} label={tc("Understood")} onPress={onClose} />
      </View>
    </GuideSheet>
  );
}

/** The store list, as the Payout form's bank list: search, then one row per store. */
function StoresSheet({
  onClose,
  onPick,
  onRetry,
  options,
  selected,
  status,
}: {
  onClose(): void;
  onPick(option: MissingShopOption): void;
  onRetry(): void;
  options: readonly MissingShopOption[];
  selected: string;
  status: MissingFillGuideProps["shopsStatus"];
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = needle ? options.filter((option) => option.label.toLowerCase().includes(needle)) : options;
  return (
    <GuideSheet centerTitle fromTop={120} gap={8} onClose={onClose} testID="missing-guide-stores" title={tc("Choose a store")} visible>
      {status === "ready" ? <GuideSearch onChange={setQuery} placeholder={tc("Search brands")} value={query} /> : null}
      {status === "loading" ? <ActivityIndicator color={g.greenText} style={styles.sheetState} /> : null}
      {status === "error" ? (
        <View style={styles.sheetState}>
          <GText color={g.ink2} size={14} style={missingStyles.center}>
            {tc("Couldn't load stores")}
          </GText>
          <GuideTextLink label={tc("Try again")} onPress={onRetry} />
        </View>
      ) : null}
      {status === "empty" ? (
        <GText color={g.ink2} size={14} style={[missingStyles.center, styles.sheetState]}>
          {tc("No stores to choose yet")}
        </GText>
      ) : null}
      {status === "ready" ? (
        <ScrollView keyboardShouldPersistTaps="handled">
          {shown.length === 0 ? (
            <GText color={g.ink2} size={14} style={[missingStyles.center, styles.sheetState]}>
              {tc("No brands match your search.")}
            </GText>
          ) : null}
          {shown.map((option) => {
            const picked = option.label === selected;
            return (
              <MotionPressable
                hoverLift={false}
                pressScale={motion.scale.subtlePress}
                accessibilityLabel={option.live ? option.label : `${option.label}, ${tc("No longer live")}`}
                accessibilityRole="button"
                accessibilityState={{ selected: picked }}
                key={option.offerId || option.label}
                onPress={() => {
                  // Only a real change ticks: the store already chosen changes nothing.
                  if (!picked) playHaptic("segmentChange");
                  onPick(option);
                }}
                pressedTint={g.surface}
                style={[styles.storeRow]}
              >
                <MissingDisc />
                <View style={missingStyles.words}>
                  <GText size={16}>{option.label}</GText>
                  {option.live ? null : (
                    <GText color={g.ink3} size={12}>
                      {tc("No longer live")}
                    </GText>
                  )}
                </View>
                {picked ? <Check color={g.green} size={20} /> : null}
              </MotionPressable>
            );
          })}
        </ScrollView>
      ) : null}
    </GuideSheet>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    add: { alignItems: "center", borderColor: g.lineStrong, borderRadius: 12, borderStyle: "dashed", borderWidth: 1.5, gap: 2, justifyContent: "center" },
    afterCard: { marginTop: -4 },
    box: { alignItems: "center", backgroundColor: g.card, borderRadius: 12, borderWidth: 1, flexDirection: "row", gap: 12, height: 52, paddingHorizontal: 16 },
    checkButtons: { marginTop: 8 },
    checkLines: { gap: 12 },
    field: { gap: 8 },
    form: { marginTop: 24 },
    gap16: { marginTop: 16 },
    gap24: { marginTop: 24 },
    grid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
    helper: { marginTop: -2 },
    input: { color: g.ink, flex: 1, fontSize: 16, height: 50, minWidth: 0 },
    lineRow: { alignItems: "center", backgroundColor: g.card, borderColor: g.line, borderRadius: 16, borderWidth: 1, flexDirection: "row", gap: 12, marginTop: 24, minHeight: 64, padding: 16 },
    noteBox: { backgroundColor: g.card, borderRadius: 12, borderWidth: 1, height: 88, paddingHorizontal: 16, paddingVertical: 14 },
    noteInput: { color: g.ink, flex: 1, fontSize: 16, lineHeight: 22, textAlignVertical: "top" },
    noteValue: { flexShrink: 1 },
    pair: { alignItems: "flex-start", flexDirection: "row", gap: 12 },
    partnerNote: { alignItems: "flex-start", backgroundColor: g.surface, borderRadius: 12, flexDirection: "row", gap: 8, padding: 12 },
    photos: { gap: 12 },
    photosHead: { alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "space-between" },
    remove: { alignItems: "center", backgroundColor: g.solid, borderRadius: GUIDE_ROUND, height: 24, justifyContent: "center", position: "absolute", right: -8, top: -8, width: 24 },
    rule: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 52 },
    rules: { alignItems: "center", backgroundColor: g.tint, borderColor: g.tintEdge, borderRadius: 16, borderWidth: 1, flexDirection: "row", gap: 8, marginBottom: 24, minHeight: 72, paddingHorizontal: 16, paddingVertical: 12 },
    rulesButton: { marginTop: 16 },
    sheetState: { alignItems: "center", gap: 8, paddingVertical: 24 },
    storeRow: { alignItems: "center", borderBottomColor: g.line, borderBottomWidth: 1, flexDirection: "row", gap: 12, minHeight: 56 },
    thumb: { borderRadius: 12 },
    tile: { alignItems: "center", backgroundColor: g.surface, borderRadius: 12, justifyContent: "center", position: "relative" },
    tileFailed: { borderColor: g.red, borderWidth: 2 },
    // The drawing puts 8 (not the block's 12) between the grid and the line under it.
    underGrid: { marginTop: -4 },
  });
