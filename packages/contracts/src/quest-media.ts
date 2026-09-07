/**
 * Canonical quest media slot registry.
 *
 * A quest carries one image per (surface, locale). Admin uploads them, the API
 * validates/stores them under the same key, and the customer app resolves each
 * one to a screen surface.
 *
 * Shared by admin (upload grid + FormData) and the customer app (media
 * resolver). The API keeps a runtime copy in
 * `apps/api/src/point/quest-media.validation.ts` because its SWC-built runtime
 * cannot load this source package — parity is enforced by
 * `apps/api/src/point/quest-media-slots.contract-parity.spec.ts`.
 *
 * Adding a slot is not a one-line change: the key is fanned out across a multer
 * field list, a Mongoose role enum, the media-cleanup live-reference guard, the
 * public field allowlist, and the revision clone. Miss the cleanup guard and the
 * worker deletes an object a live quest still references. `QUEST_MEDIA_SLOTS` is
 * the single list those must all be checked against.
 */
export type QuestMediaSurface = "hero" | "howToEarn" | "promo" | "card";

export type QuestMediaLocale = "en" | "th";

export type QuestMediaSlot = {
  /** Wire, Mongo field, multipart field, and R2 role name — all the same string. */
  readonly key: string;
  /** Operator-facing label. Used verbatim in admin labels and API error copy. */
  readonly label: string;
  /**
   * Whether a create must supply this slot. The right-hand sub banner is
   * optional: quests predating it simply render without that card.
   */
  readonly required: boolean;
  readonly locale: QuestMediaLocale;
  readonly surface: QuestMediaSurface;
  /**
   * Target pixel size, and the MINIMUM width the API accepts.
   *
   * The customer screen uses these as its pre-measurement shape, and the admin
   * editor shows them as the upload spec. Since 1 Sep 2026 the API enforces
   * them too: an upload may be larger, but must not be narrower. Enforced
   * server-side rather than in the browser — a browser-only gate is the one an
   * operator cannot bypass and the one no other caller honours.
   */
  readonly width: number;
  readonly height: number;
  /**
   * Whether the height follows the artwork instead of this slot's shape.
   *
   * The hero is a fixed 16:9 frame: a different shape there is stretched or
   * cropped by the layout, so it is refused. The sub banners are cards that
   * size to their own image, so a taller explainer graphic is a legitimate
   * design rather than a mistake — `height` is the pre-measurement fallback,
   * not a demand.
   *
   * A flexible slot still has a ceiling
   * (`QUEST_MEDIA_MAX_HEIGHT_MULTIPLE`), because "any height" with no limit
   * means one wrong export can take over the customer's screen.
   */
  readonly heightFlexible: boolean;
};

/**
 * How many times its own width a flexible-height banner may be.
 *
 * 3x covers every long "how to earn" explainer anyone has drawn, and still
 * refuses the wrong-file case that would otherwise render as a screen-height
 * ribbon on the quest page. Chosen with the operator, 1 Sep 2026.
 */
export const QUEST_MEDIA_MAX_HEIGHT_MULTIPLE = 3;

export const QUEST_MEDIA_SLOTS = [
  {
    // 1920x1080 replaced the documented 1200x675 on 1 Sep 2026. Identical 16:9
    // shape, so no customer surface changes; the old number was simply too
    // small to be worth shipping as the target.
    key: "banner_en",
    label: "Banner EN",
    required: true,
    locale: "en",
    surface: "hero",
    width: 1920,
    height: 1080,
    heightFlexible: false,
  },
  {
    key: "banner_th",
    label: "Banner TH",
    required: true,
    locale: "th",
    surface: "hero",
    width: 1920,
    height: 1080,
    heightFlexible: false,
  },
  {
    key: "sub_banner_en",
    label: "Sub banner EN",
    required: true,
    locale: "en",
    surface: "howToEarn",
    width: 1216,
    height: 930,
    heightFlexible: true,
  },
  {
    key: "sub_banner_th",
    label: "Sub banner TH",
    required: true,
    locale: "th",
    surface: "howToEarn",
    width: 1216,
    height: 930,
    heightFlexible: true,
  },
  {
    key: "sub_banner_right_en",
    label: "Sub banner right EN",
    required: false,
    locale: "en",
    surface: "promo",
    width: 484,
    height: 320,
    heightFlexible: true,
  },
  {
    key: "sub_banner_right_th",
    label: "Sub banner right TH",
    required: false,
    locale: "th",
    surface: "promo",
    width: 484,
    height: 320,
    heightFlexible: true,
  },
  {
    // The quest CARD, on the list screen that appears once more than one quest
    // can run at a time. Facebook cover ratio, chosen by the operator on
    // 2 Sep 2026 because it is the shape their artwork is already produced in.
    //
    // Not height-flexible: the card is a fixed frame in a grid of cards, so a
    // taller export is not a design, it is a card that pushes its neighbours
    // out of line. Bigger at the SAME ratio is fine, which is what the width
    // floor plus the ratio check already allow.
    //
    // Optional, because every quest that exists predates it. A quest with no
    // card art falls back to its hero banner, which is 16:9 and crops.
    key: "card_banner_en",
    label: "Card banner EN",
    required: false,
    locale: "en",
    surface: "card",
    width: 851,
    height: 315,
    heightFlexible: false,
  },
  {
    key: "card_banner_th",
    label: "Card banner TH",
    required: false,
    locale: "th",
    surface: "card",
    width: 851,
    height: 315,
    heightFlexible: false,
  },
] as const satisfies readonly QuestMediaSlot[];

/**
 * Byte ceiling for a single quest banner, tighter than the 10 MB the media
 * pipeline allows elsewhere: a quest save carries up to six images in ONE
 * multipart request, so the global per-file limit is the wrong ceiling here.
 *
 * The API keeps its own copy (`QUEST_BANNER_MAX_BYTES`) because its runtime
 * cannot load this package; parity is asserted by
 * `quest-media-slots.contract-parity.spec.ts`. Shared so the admin can print
 * the same number it will be judged against.
 */
export const QUEST_MEDIA_MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export type QuestMediaSlotKey = (typeof QUEST_MEDIA_SLOTS)[number]["key"];

export const QUEST_MEDIA_SLOT_KEYS = QUEST_MEDIA_SLOTS.map(
  (slot) => slot.key,
) as readonly QuestMediaSlotKey[];

/** Slots a create request must supply. Kept separate so operator copy stays honest. */
export const QUEST_MEDIA_REQUIRED_SLOTS = QUEST_MEDIA_SLOTS.filter(
  (slot) => slot.required,
);

export function questMediaSlotsForSurface(
  surface: QuestMediaSurface,
): readonly QuestMediaSlot[] {
  return QUEST_MEDIA_SLOTS.filter((slot) => slot.surface === surface);
}

export function isQuestMediaSlotKey(value: string): value is QuestMediaSlotKey {
  return (QUEST_MEDIA_SLOT_KEYS as readonly string[]).includes(value);
}

/**
 * Aspect ratio for the slots that render on a surface, so a screen sizes its
 * image from the registry rather than repeating the numbers.
 *
 * Both locales of a surface share dimensions by construction; this asserts it
 * rather than assuming, because a mismatched pair would silently letterbox one
 * language and not the other.
 */
export function questMediaAspectRatio(surface: QuestMediaSurface): number {
  const slots = questMediaSlotsForSurface(surface);
  const [first] = slots;
  if (!first) {
    throw new Error(`No quest media slot registered for surface ${surface}`);
  }
  const mismatched = slots.find(
    (slot) => slot.width !== first.width || slot.height !== first.height,
  );
  if (mismatched) {
    throw new Error(
      `Quest media slots on surface ${surface} disagree on dimensions: ${first.key} is ${first.width}x${first.height}, ${mismatched.key} is ${mismatched.width}x${mismatched.height}`,
    );
  }
  return first.width / first.height;
}
