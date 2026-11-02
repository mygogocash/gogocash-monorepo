import { clearedQuestBanners } from "@/components/quest/questCampaignFormData";
import type { TaskDraft } from "@/components/quest/questTaskEditor";

import {
  emptyCreateQuestDraft,
  type CreateQuestDraft,
  type CreateQuestPrize,
} from "./createQuestModel";

/** Five brand tasks — the launch floor. */
const FIXTURE_TASKS: TaskDraft[] = [
  brand("Shopee TH", "o-shopee", 100),
  brand("Lazada TH", "o-lazada", 100),
  brand("Agoda", "o-agoda", 80),
  brand("Grab", "o-grab", 80),
  brand("Central", "o-central", 60),
];

function brand(name: string, offer: string, points: number): TaskDraft {
  return {
    clientId: `task-${offer}`,
    task_type: "brand_purchase",
    points,
    sort_order: 0,
    enabled: true,
    wording_en: `Shop at ${name}`,
    wording_th: `ช้อปที่ ${name}`,
    offer,
    offer_id: 1,
    merchant_id: 1,
  };
}

export const FIXTURE_PRIZES: CreateQuestPrize[] = [
  { clientId: "p1", rank: 1, reward: 1200, currency: "THB" },
  { clientId: "p2", rank: 2, reward: 800, currency: "THB" },
  { clientId: "p3", rank: 3, reward: 500, currency: "THB" },
];

/** Board 1A–1D ready draft (pictures still empty → 1E). */
export function fixtureDraftMissingPictures(): CreateQuestDraft {
  const draft = emptyCreateQuestDraft(new Date("2026-10-15T00:00:00.000Z"));
  return {
    ...draft,
    kind: "ggq",
    name: "GGQ November 2026",
    startDate: "2026-11-01T00:00",
    endDate: "2026-11-30T23:59",
    cardEn: "Shop and climb the board",
    cardTh: "ช้อปแล้วไต่อันดับ",
    tasks: FIXTURE_TASKS,
    prizes: FIXTURE_PRIZES,
    banners: clearedQuestBanners(),
  };
}

/** Full draft with required picture files for launch tests. */
export function fixtureDraftReadyToLaunch(): CreateQuestDraft {
  const base = fixtureDraftMissingPictures();
  const file = (name: string) =>
    new File([new Uint8Array([1, 2, 3])], name, { type: "image/png" });
  return {
    ...base,
    banners: {
      ...clearedQuestBanners(),
      bannerEn: file("banner-en.png"),
      bannerTh: file("banner-th.png"),
      subBannerEn: file("left-en.png"),
      subBannerTh: file("left-th.png"),
    },
  };
}

export const FIXTURE_DIRECT_CREATE_OFF =
  "Direct Quest creation is disabled while revision workflow is active. Open an existing Quest and create a future revision instead.";

export const FIXTURE_LAUNCH_REFUSED =
  "A tier audience needs the new quest engine, which is not on yet.";
