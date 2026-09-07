import {
  QUEST_MEDIA_SLOTS,
  type QuestMediaSlotKey,
  type QuestMediaSurface,
} from "@gogocash/contracts";

/**
 * The banner slots the campaign editor renders, derived from the one registry
 * that owns them rather than restated.
 *
 * `QuestTable` previously carried an inline tuple of
 * `[label, draftKey, slotKey, required]` — a third copy of `QUEST_MEDIA_SLOTS`
 * alongside the API's. A slot added to the registry would render nowhere and
 * nothing would fail. Deriving means a new slot appears here automatically,
 * and `CampaignBannerDraftKey` below makes the compiler check that the draft
 * actually has somewhere to put it.
 */
/** `sub_banner_right_en` -> `subBannerRightEn`, at the type level. */
type SnakeToCamel<S extends string> = S extends `${infer Head}_${infer Tail}`
  ? `${Head}${Capitalize<SnakeToCamel<Tail>>}`
  : S;

/**
 * The draft field for every registry slot, derived rather than listed.
 *
 * This was a hand-written union guarded by a cast, which did not guard
 * anything: `string as CampaignBannerDraftKey` always succeeds, so a seventh
 * slot compiled cleanly and simply had nowhere to land. Deriving the union
 * makes the draft type gain the key on its own, and every holder of a draft —
 * `QuestCampaignBannerDraft`, `CampaignDraft` — fails to compile until it does
 * too.
 */
export type CampaignBannerDraftKey = SnakeToCamel<QuestMediaSlotKey>;

export type QuestBannerField = {
  /** Registry key, and the quest document field the saved image lands on. */
  slotKey: QuestMediaSlotKey;
  /** Key on `CampaignDraft` holding the pending `File`. */
  draftKey: CampaignBannerDraftKey;
  label: string;
  required: boolean;
  /** Where the image renders for the customer: hero, howToEarn, promo, card. */
  surface: QuestMediaSurface;
  /** Target pixel size, and the minimum width the API accepts. */
  width: number;
  height: number;
  /**
   * Whether the customer card sizes to the artwork instead of this shape.
   * Decides whether the editor prints an exact size or a width-only rule —
   * "1216×930" beside a flexible card reads as a demand and would stop
   * someone shipping a taller graphic the API accepts.
   */
  heightFlexible: boolean;
};

/** Human-readable placement, so the editor names a position not a field. */
export const QUEST_BANNER_SURFACE_LABEL: Record<QuestMediaSurface, string> = {
  hero: "Main banner",
  howToEarn: "Sub banner · left",
  promo: "Sub banner · right",
  card: "Quest card",
};

/** `sub_banner_right_en` -> `subBannerRightEn`. */
function toDraftKey(slotKey: string): string {
  return slotKey.replace(/_([a-z])/g, (_match, letter: string) =>
    letter.toUpperCase(),
  );
}

export const QUEST_BANNER_FIELDS: readonly QuestBannerField[] =
  QUEST_MEDIA_SLOTS.map((slot) => ({
    slotKey: slot.key,
    // Safe by construction rather than by assertion: `toDraftKey` is the
    // runtime twin of `SnakeToCamel`, so the value it returns is a member of
    // the derived union for any key the registry can hold.
    draftKey: toDraftKey(slot.key) as CampaignBannerDraftKey,
    label: slot.label,
    required: slot.required,
    surface: slot.surface,
    width: slot.width,
    height: slot.height,
    heightFlexible: slot.heightFlexible,
  }));

/**
 * Slots grouped the way the customer screen lays them out, so the editor can
 * label them Main / Left / Right instead of listing six files with no spatial
 * meaning.
 */
export function questBannerFieldsForSurface(
  surface: QuestMediaSurface,
): readonly QuestBannerField[] {
  return QUEST_BANNER_FIELDS.filter((field) => field.surface === surface);
}
