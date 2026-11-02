/**
 * #4537: each country's program order on the brand page (founder, 28 Oct
 * 2026; design canvas, Brands tab, page 2A). "Main link" is now the
 * **Primary**; every other program of the country has a place: 2nd, 3rd and
 * so on. Customers get the Primary. When it stops working (switched off,
 * paused by the partner, cashback not allowed, taps failing), the next live
 * program in the order takes over, even on another partner, because the admin
 * chose the order (founder decision, 1 Nov 2026).
 *
 * A country follows its order only once an admin saved one. Until then it
 * keeps today's rule (`effectiveMainLinkId`): the admin's main-link pick, else
 * the only live program, else nothing, so a country with two live programs
 * and no choice still waits for an admin (#3883: the system never picks
 * between partners by itself).
 *
 * Pure: the brand page, its saves and the customer list read the same rules.
 */
import type { ProgrammeState, ProgrammeView } from './brand-page.util';

/** The board's order: Live, Inactive, Paused, Waiting for review. */
const STATE_PLACE: Record<ProgrammeState, number> = {
  live: 0,
  inactive: 1,
  cashback_not_allowed: 1,
  rejected: 1,
  hidden_by_partner: 2,
  pending_review: 3,
};

/** "Primary", "2nd", "3rd", "4th" … "11th", "21st". */
export function placeWord(place: number): string {
  if (place === 0) return 'Primary';
  const n = place + 1;
  const lastTwo = n % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${n}th`;
  const suffix = ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[
    n % 10
  ];
  return `${n}${suffix ?? 'th'}`;
}

type SavedOrder = {
  country: string;
  offer_ids?: unknown[] | null;
  set_at?: Date | string | null;
};

function savedAt(entry: SavedOrder): number {
  const t = entry.set_at ? new Date(entry.set_at).getTime() : 0;
  return Number.isFinite(t) ? t : 0;
}

/** The latest order saved for a country (two saves at once can leave two). */
export function savedOrderFor<T extends SavedOrder>(
  orders: readonly T[] | null | undefined,
  country: string,
): T | null {
  const entries = (orders ?? []).filter((o) => o?.country === country);
  if (!entries.length) return null;
  return entries.reduce((a, b) => (savedAt(b) >= savedAt(a) ? b : a));
}

/**
 * The first order of a country with none saved: today's list order. The main
 * link first, then Live, Inactive, Paused and Waiting for review, each by the
 * highest rate, then A to Z (then the id, so the order never depends on the
 * query).
 */
export function defaultOrder(
  programmes: readonly ProgrammeView[],
  mainId: string | null,
): string[] {
  return [...programmes]
    .sort(
      (a, b) =>
        Number(b.offer_id === mainId) - Number(a.offer_id === mainId) ||
        STATE_PLACE[a.state] - STATE_PLACE[b.state] ||
        (b.highest_rate ?? -1) - (a.highest_rate ?? -1) ||
        a.name.localeCompare(b.name) ||
        a.offer_id.localeCompare(b.offer_id),
    )
    .map((p) => p.offer_id);
}

/**
 * The order a country uses. A saved order keeps only the programs that still
 * work in the country (each once); a program that joined since goes at the
 * end, in today's list order. With nothing saved it is the first order.
 */
export function countryOrder(
  programmes: readonly ProgrammeView[],
  saved: readonly unknown[] | null,
  mainId: string | null,
): string[] {
  if (!saved) return defaultOrder(programmes, mainId);
  const here = new Set(programmes.map((p) => p.offer_id));
  const kept = [
    ...new Set(saved.map((id) => String(id)).filter((id) => here.has(id))),
  ];
  const keptSet = new Set(kept);
  const joined = defaultOrder(
    programmes.filter((p) => !keptSet.has(p.offer_id)),
    null,
  );
  return [...kept, ...joined];
}

/**
 * Whether a program in the order can be the one customers get: live, its taps
 * working, and "Partner allows cashback" answered Yes, the same checks as
 * Make main link (#4297).
 */
function canServe(programme: ProgrammeView | undefined): boolean {
  return (
    !!programme &&
    programme.state === 'live' &&
    programme.taps_failing !== true &&
    programme.cashback_answered === true
  );
}

/** The first program in the order that can serve customers, else none. */
export function programInUse(
  order: readonly string[],
  byId: ReadonlyMap<string, ProgrammeView>,
): string | null {
  return order.find((id) => canServe(byId.get(id))) ?? null;
}

/** One program moved to a place; the programs between shift by one. */
export function moveInOrder(
  order: readonly string[],
  offerId: string,
  place: number,
): string[] {
  const next = order.filter((id) => id !== offerId);
  next.splice(place, 0, offerId);
  return next;
}

const REGION_NAMES = new Intl.DisplayNames(['en'], { type: 'region' });

/** "Thailand" for TH; the code itself when it has no name. */
export function countryName(code: string): string {
  try {
    return REGION_NAMES.of(code) ?? code;
  } catch {
    return code;
  }
}

/** "Thailand", "Singapore and Thailand", "Malaysia, Singapore and Thailand". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The brand history line when an admin saves a country's first order as the
 * page showed it, the Primary unchanged: "Saved the order in Thailand as
 * shown, with Shopee TH - CPS primary".
 */
export function orderSavedSummary(country: string, primary: string): string {
  return `Saved the order in ${countryName(country)} as shown, with ${primary} primary`;
}

/**
 * The brand history line for an admin's move, in the drawing's words:
 * "Made Shopee TH - App primary in Thailand (was Shopee TH - CPS)", or
 * "Moved Shopee TH - KOL to 2nd in Thailand (was 3rd)".
 */
export function orderChangeSummary(change: {
  name: string;
  country: string;
  from: number;
  to: number;
  previousPrimary: string | null;
  newPrimary: string | null;
}): string {
  const where = countryName(change.country);
  if (change.to === 0) {
    return change.previousPrimary && change.previousPrimary !== change.name
      ? `Made ${change.name} primary in ${where} (was ${change.previousPrimary})`
      : `Made ${change.name} primary in ${where}`;
  }
  const moved = `Moved ${change.name} to ${placeWord(change.to)} in ${where} (was ${placeWord(change.from)})`;
  return change.from === 0 && change.newPrimary
    ? `${moved}, so ${change.newPrimary} is primary`
    : moved;
}
