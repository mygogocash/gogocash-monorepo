/**
 * Banner slots — read, and per-slot edits.
 *
 * NOT a replace-set, unlike app-open popups. Each save carries one slot's
 * suffixed fields (`enabled_3`, `start_date_3`, …) and the server leaves the
 * other slots alone. That makes this the safer of the two banner shapes, and it
 * is why the confirmation here names a slot rather than counting deletions.
 *
 * ARTWORK IS PRESERVED BY OMISSION
 *
 * The web form appends `image_N` only when the operator picked a File. A save
 * without one keeps the stored image. That is what makes a native port useful
 * without a file picker: the phone job is taking a slot down or changing its
 * schedule, not replacing artwork.
 */
import type { AdminApiClient } from "./client";

export const BANNER_SLOT_IDS = [1, 2, 3, 4, 5] as const;
export type BannerSlotId = (typeof BANNER_SLOT_IDS)[number];

export type BannerManagedSlot = { slot: BannerSlotId; label: string };

/**
 * The two surfaces ported. Each is a distinct endpoint holding its own slots;
 * `/admin/banner-home-small` is deliberately absent — the web admin labels it
 * "Legacy home small surface (not managed)".
 *
 * `managedSlots` mirrors the web admin's slot descriptors
 * (apps/admin/src/lib/bannerAdminSurfaces.ts): the home surface manages all
 * five positions, a specific-page carousel manages slots 1-3 only, and status
 * reviews must not report the unmanaged ones.
 */
export const BANNER_SURFACES: Record<
  "home" | "all-brands",
  { path: string; title: string; managedSlots: readonly BannerManagedSlot[] }
> = {
  home: {
    path: "/admin/banner-home",
    title: "Home page banner",
    managedSlots: [
      { slot: 1, label: "Top carousel slide No. 1" },
      { slot: 2, label: "Top carousel slide No. 2" },
      { slot: 3, label: "Top carousel slide No. 3" },
      { slot: 4, label: "Lower small banner No. 1 (left)" },
      { slot: 5, label: "Lower small banner No. 2 (right)" },
    ],
  },
  "all-brands": {
    path: "/admin/banner-specific-page/all-brands",
    title: "All brands page banner",
    managedSlots: [
      { slot: 1, label: "Slide No. 1" },
      { slot: 2, label: "Slide No. 2" },
      { slot: 3, label: "Slide No. 3" },
    ],
  },
};

export type BannerSurfaceId = keyof typeof BANNER_SURFACES;

/**
 * One object with per-slot suffixed fields, not an array of rows. This is the
 * shape the registry entry meant by "slot-keyed": there is no row to render, so
 * the screen projects slots out of it.
 */
export type BannerData = Record<string, unknown>;

export type BannerSlot = {
  slot: BannerSlotId;
  link: string;
  enabled: boolean;
  startDate: string;
  endDate: string;
  hasImage: boolean;
};

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Project the suffixed object into slots the UI can list. */
export function readSlots(data: BannerData | null | undefined): BannerSlot[] {
  const source = data ?? {};
  return BANNER_SLOT_IDS.map((slot) => ({
    slot,
    link: str(source[`link_${slot}`]),
    // Absent means enabled on this API, matching the web form's `?? true`.
    enabled:
      source[`enabled_${slot}`] !== false &&
      source[`enabled_${slot}`] !== "false",
    startDate: str(source[`start_date_${slot}`]),
    endDate: str(source[`end_date_${slot}`]),
    hasImage: Boolean(str(source[`image_${slot}`])),
  }));
}

export async function fetchBannerSurface(
  client: AdminApiClient,
  surface: BannerSurfaceId,
): Promise<BannerSlot[]> {
  const body = await client.request<BannerData>(BANNER_SURFACES[surface].path);
  return readSlots(body);
}

/**
 * The raw suffixed object, unprojected — what the shared
 * listInactiveBannerSlots derivation in @gogocash/contracts consumes.
 */
export async function fetchBannerSurfaceData(
  client: AdminApiClient,
  surface: BannerSurfaceId,
): Promise<BannerData> {
  return client.request<BannerData>(BANNER_SURFACES[surface].path);
}

/**
 * Save ONE slot. Sends the suffixed fields the web form sends, minus the image
 * — omitting `image_N` is what preserves the stored artwork.
 *
 * Multipart on the web because of the file. Without a file there is nothing
 * multipart about it, so this posts form-encoded, which every one of these
 * fields already is.
 */
export async function saveBannerSlot(
  client: AdminApiClient,
  surface: BannerSurfaceId,
  slot: BannerSlot,
): Promise<void> {
  const form = new URLSearchParams();
  form.set(`link_${slot.slot}`, slot.link);
  form.set(`enabled_${slot.slot}`, String(slot.enabled));
  form.set(`start_date_${slot.slot}`, slot.startDate);
  form.set(`end_date_${slot.slot}`, slot.endDate);

  await client.request(BANNER_SURFACES[surface].path, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
}

/** What the confirmation says. Exported so the wording is test-pinned. */
export function describeSlotSave(
  surface: BannerSurfaceId,
  before: BannerSlot,
  after: BannerSlot,
): { effect: string; consequences: string[] } {
  const where = BANNER_SURFACES[surface].title;
  const effect = after.enabled
    ? `Enable slot ${after.slot} on the ${where}`
    : `Take slot ${after.slot} off the ${where}`;

  const consequences: string[] = [];
  if (before.enabled && !after.enabled) {
    consequences.push("Customers stop seeing this banner immediately.");
  }
  if (!before.enabled && after.enabled && !after.hasImage) {
    // Enabling an empty slot is the mistake this screen makes easy, because
    // the artwork is not visible on a phone list.
    consequences.push("This slot has no image — nothing will render.");
  }
  if (before.link !== after.link) {
    consequences.push(`Link becomes ${after.link.trim() || "empty"}.`);
  }
  return { effect, consequences };
}
