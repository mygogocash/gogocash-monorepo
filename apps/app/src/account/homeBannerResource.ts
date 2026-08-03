import {
  DEFAULT_BANNER_LINK_KIND,
  isBannerLinkKind,
  resolveBannerAppDestinationPath,
  type BannerLinkKind,
} from "@gogocash/contracts";

import type { AccountDataSource } from "@mobile/auth/routeGuard";
import { resolveRemoteImageUri } from "@mobile/api/mediaUrl";
import {
  HERO_BANNER_IMAGE_WIDTH,
  SIDE_BANNER_IMAGE_WIDTH,
} from "@mobile/api/optimizedImageUrl";
import { getMobileEnv } from "@mobile/config/env";

/**
 * Maps the backend's wide single-document banner shape
 * (GET /offer/banner-home → one doc with image_1..5 + link_1..5) into the
 * array shape the home screen renders (webHomeHeroBanners).
 *
 * This is the "legacy flat backend → new array UI" bridge — the pattern stamp
 * for wiring the other admin-configured domains (coupons, top-brands, quests).
 */

/** Raw payload from GET /offer/banner-home (bannerModel.findOne() → doc | null). */
export type BannerHomeDocument = {
  image_1?: string | null;
  image_2?: string | null;
  image_3?: string | null;
  image_4?: string | null;
  image_5?: string | null;
  link_1?: string | null;
  link_2?: string | null;
  link_3?: string | null;
  link_4?: string | null;
  link_5?: string | null;
  /*
   * #1412 — how each slot's link should be read. Absent means `external`, which
   * is every banner that predates the change, so nothing needs backfilling.
   */
  link_kind_1?: string | null;
  link_kind_2?: string | null;
  link_kind_3?: string | null;
  link_kind_4?: string | null;
  link_kind_5?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  enabled_1?: boolean | null;
  enabled_2?: boolean | null;
  enabled_3?: boolean | null;
  enabled_4?: boolean | null;
  enabled_5?: boolean | null;
  start_date_1?: string | null;
  start_date_2?: string | null;
  start_date_3?: string | null;
  start_date_4?: string | null;
  start_date_5?: string | null;
  end_date_1?: string | null;
  end_date_2?: string | null;
  end_date_3?: string | null;
  end_date_4?: string | null;
  end_date_5?: string | null;
} | null;

/**
 * Unified home-hero banner. Fixtures carry a local `asset` key; backend banners
 * carry a remote `imageUri`. The screen renders `{ uri: imageUri }` when present,
 * otherwise the bundled `asset`.
 */
export type HomeHeroBanner = {
  id: string;
  href: string;
  /**
   * #1412 — `external` opens outside the app (a partner page); `app` is an
   * in-app route and must be pushed with the router so the member never leaves
   * GoGoCash to look at a page GoGoCash already has.
   */
  linkKind?: BannerLinkKind;
  placement: "main" | "side";
  asset?: string;
  imageUri?: string;
};

/**
 * Spec (pinned by home-banner-resource.test.ts):
 * - `null` doc → `[]`
 * - iterate slots 1..5; skip a slot whose `image_N` is empty/missing
 * - skip disabled slots:
 *   - enabled_N can explicitly disable a slot.
 *   - slots without enabled_N are still eligible.
 * - skip slot outside active date window:
 *   - start_date_N/end_date_N apply per slot when present.
 *   - otherwise fallback to doc-level start_date/end_date.
 * - placement: slots 1-3 → "main", slots 4-5 → "side"
 * - id: `home-banner-${N}`
 * - href: `link_N` if non-empty, else "/"
 * - imageUri: `image_N`
 */
export function mapBackendHomeBanners(doc: BannerHomeDocument): HomeHeroBanner[] {
  if (!doc) {
    return [];
  }

  const now = new Date();
  const slots = [1, 2, 3, 4, 5] as const;

  const parseScheduleDate = (
    value: unknown,
  ): { instant: Date; dateOnly: boolean } | null => {
    if (typeof value !== "string" && typeof value !== "number") {
      return null;
    }

    if (typeof value === "string") {
      const trimmed = value.trim();
      const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (dateOnly) {
        const local = new Date(
          Number(dateOnly[1]),
          Number(dateOnly[2]) - 1,
          Number(dateOnly[3]),
        );
        return Number.isNaN(local.getTime())
          ? null
          : { instant: local, dateOnly: true };
      }
    }

    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime())
      ? null
      : { instant: parsed, dateOnly: false };
  };

  const startOfLocalDay = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate());

  const endOfLocalDay = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);

  const isBeforeStart = (
    start: { instant: Date; dateOnly: boolean },
    at: Date,
  ) => {
    const threshold = start.dateOnly ? startOfLocalDay(start.instant) : start.instant;
    return threshold.getTime() > at.getTime();
  };

  const isAfterEnd = (end: { instant: Date; dateOnly: boolean }, at: Date) => {
    const threshold = end.dateOnly ? endOfLocalDay(end.instant) : end.instant;
    return threshold.getTime() < at.getTime();
  };

  const isEnabled = (docSlotValue: unknown): boolean => {
    if (typeof docSlotValue === "boolean") {
      return docSlotValue;
    }

    if (typeof docSlotValue === "number") {
      return docSlotValue !== 0;
    }

    if (typeof docSlotValue === "string") {
      const normalized = docSlotValue.trim().toLowerCase();
      return normalized === "true" || normalized === "1";
    }

    return Boolean(docSlotValue);
  };

  const hasField = (key: string): boolean =>
    Object.prototype.hasOwnProperty.call(doc, key);

  return slots
    .map((n) => {
      const startKey = `start_date_${n}`;
      const endKey = `end_date_${n}`;
      const enabledKey = `enabled_${n}`;

      return {
        n,
        image: doc[`image_${n}` as keyof BannerHomeDocument],
        link: doc[`link_${n}` as keyof BannerHomeDocument],
        linkKind: doc[`link_kind_${n}` as keyof BannerHomeDocument],
        enabledRaw: doc[enabledKey as keyof BannerHomeDocument],
        start: hasField(startKey)
          ? parseScheduleDate(doc[startKey as keyof BannerHomeDocument])
          : parseScheduleDate(doc.start_date),
        end: hasField(endKey)
          ? parseScheduleDate(doc[endKey as keyof BannerHomeDocument])
          : parseScheduleDate(doc.end_date),
      };
    })
    .filter((slot) => {
      if (!slot.image) {
        return false;
      }

      if (hasField(`enabled_${slot.n}`) && slot.enabledRaw != null) {
        if (!isEnabled(slot.enabledRaw)) {
          return false;
        }
      }

      if (slot.start && isBeforeStart(slot.start, now)) {
        return false;
      }

      if (slot.end && isAfterEnd(slot.end, now)) {
        return false;
      }

      return true;
    })
    .map((slot) => {
      const placement: HomeHeroBanner["placement"] =
        slot.n <= 3 ? "main" : "side";
      // Resolve against the API host, matching every other media surface — a
      // server-relative image_N is unfetchable on native without one.
      const imageUri = resolveRemoteImageUri(slot.image, getMobileEnv().apiUrl, {
        width:
          placement === "main" ? HERO_BANNER_IMAGE_WIDTH : SIDE_BANNER_IMAGE_WIDTH,
      });

      return { imageUri, placement, slot };
    })
    // A ref the resolver rejects (e.g. an admin-only `local-media:` handle the
    // customer app cannot stream) is not renderable. Backend banners carry no
    // bundled `asset`, and resolveHeroBannerImageSource prefers imageUri over
    // asset, so forwarding the raw string guaranteed a broken tile with no
    // fallback. An unresolvable image is the same as no image — drop the slot.
    .flatMap(({ imageUri, placement, slot }): HomeHeroBanner[] =>
      imageUri
        ? [
            {
              ...resolveBannerDestination(slot.link, slot.linkKind),
              id: `home-banner-${slot.n}`,
              placement,
              imageUri,
            },
          ]
        : [],
    );
}

/**
 * #1412 — turn a stored slot destination into something the app can render.
 *
 * An admin who picks an in-app destination gets a real route push; an admin who
 * pastes a partner URL still gets the browser. The GoGoQuest banner that prompted
 * the issue was the first case being handled as the second, so tapping it left
 * the app to show `app.gogocash.co/quest` — a page the app already has, with the
 * web nav and no session.
 *
 * An `app` kind whose key does not resolve degrades to "/" rather than pushing a
 * route that does not exist. That should be unreachable — the API refuses to save
 * it — but a banner is remote config, and a member tapping into a dead route is
 * worse than one landing on home.
 */
export function resolveBannerDestination(
  link: unknown,
  linkKind: unknown,
): { href: string; linkKind?: BannerLinkKind } {
  const kind = isBannerLinkKind(linkKind) ? linkKind : DEFAULT_BANNER_LINK_KIND;

  if (kind === "app") {
    return {
      href: resolveBannerAppDestinationPath(link) ?? "/",
      linkKind: "app",
    };
  }

  /*
   * No `linkKind` on the external branch, deliberately: absent means external
   * everywhere else in this feature (schema default, DTO, resolver), so emitting
   * it here would make the app the one place that spells out the default — and
   * would change the shape of every banner object that already exists.
   */
  return {
    href: typeof link === "string" && link.trim() !== "" ? link : "/",
  };
}

/**
 * Picks the banners the home screen should render, given the resource's source.
 * - non-backend (fixtures/disabled) → the bundled `fallback` (unchanged contract)
 * - backend → the mapped backend banners, even when empty. Admin-hidden,
 *   disabled, expired, or unconfigured banners must not leak bundled fixtures.
 *
 * Spec pinned by home-banner-resource.test.ts.
 */
export function resolveHomeHeroBanners(
  source: AccountDataSource,
  data: unknown,
  fallback: readonly HomeHeroBanner[],
): HomeHeroBanner[] {
  if (source === "backend") {
    return mapBackendHomeBanners(data as BannerHomeDocument);
  }
  return [...fallback];
}
