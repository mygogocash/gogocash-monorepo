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
export type QuestMediaSurface = "hero" | "howToEarn" | "promo";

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
   * Intended pixel size. The customer screen derives its aspect ratio from
   * these, and the admin editor shows them as the upload spec, so an operator
   * is told the target instead of guessing it. Not enforced anywhere — the API
   * has no dimension check, and a browser-only gate would block legitimate
   * uploads on the one surface operators cannot bypass.
   */
  readonly width: number;
  readonly height: number;
};

export const QUEST_MEDIA_SLOTS = [
  {
    key: "banner_en",
    label: "Banner EN",
    required: true,
    locale: "en",
    surface: "hero",
    width: 1200,
    height: 675,
  },
  {
    key: "banner_th",
    label: "Banner TH",
    required: true,
    locale: "th",
    surface: "hero",
    width: 1200,
    height: 675,
  },
  {
    key: "sub_banner_en",
    label: "Sub banner EN",
    required: true,
    locale: "en",
    surface: "howToEarn",
    width: 1216,
    height: 930,
  },
  {
    key: "sub_banner_th",
    label: "Sub banner TH",
    required: true,
    locale: "th",
    surface: "howToEarn",
    width: 1216,
    height: 930,
  },
  {
    key: "sub_banner_right_en",
    label: "Sub banner right EN",
    required: false,
    locale: "en",
    surface: "promo",
    width: 484,
    height: 320,
  },
  {
    key: "sub_banner_right_th",
    label: "Sub banner right TH",
    required: false,
    locale: "th",
    surface: "promo",
    width: 484,
    height: 320,
  },
] as const satisfies readonly QuestMediaSlot[];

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
