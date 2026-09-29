import {
  HOME_SERVICE_SLOTS,
  isHomePinnableService,
  resolveHomeCustomerServices,
  type CustomerServiceEntry,
} from "@mobile/navigation/customerServiceRegistry";

/*
 * v2 More (/services): how the resolved services are grouped and described.
 *
 * Input is ONLY what resolveCustomerServices returned — country, platform,
 * product-access and flag policy already applied — so a hidden service is
 * absent here too, and GoLink's "coming soon" is the only visible disabled
 * state. Descriptions are static, functional copy: no rates, amounts, counts
 * or promises.
 */
export type Translate = (
  english: string,
  values?: Readonly<Record<string, string | number>>,
) => string;

export type ServiceGroupId = "shop" | "rewards" | "money" | "other";

export type ServiceGroup = {
  readonly id: ServiceGroupId;
  readonly services: readonly CustomerServiceEntry[];
};

const GROUP_OF: Readonly<Record<string, ServiceGroupId>> = {
  shop: "shop",
  travel: "shop",
  deals: "shop",
  golink: "shop",
  gototrack: "shop",
  favorite: "shop",
  quest: "rewards",
  referral: "rewards",
  membership: "rewards",
  spend: "money",
  "credit-score": "money",
};

const GROUP_ORDER: readonly ServiceGroupId[] = ["shop", "rewards", "money", "other"];

/** Product names stay as written in every language. */
const BRAND_LABEL_IDS = new Set(["golink", "membership", "gototrack", "spend"]);

/**
 * Registry order within each group; empty groups are dropped; an id without a
 * group lands in "Other services" so nothing disappears silently.
 */
export function groupCustomerServices(
  services: readonly CustomerServiceEntry[],
): readonly ServiceGroup[] {
  return GROUP_ORDER.map((id) => ({
    id,
    services: services.filter(
      (service) => service.id !== "more" && (GROUP_OF[service.id] ?? "other") === id,
    ),
  })).filter((group) => group.services.length > 0);
}

/** "Your services": exactly Home's service set, minus the More tile itself. */
export function yourServices(
  services: readonly CustomerServiceEntry[],
  preference?: readonly string[] | null,
): readonly CustomerServiceEntry[] {
  return resolveHomeCustomerServices(services, preference).filter(
    (service) => service.id !== "more",
  );
}

/*
 * Edits to "Your services" (edit mode on All services). Each takes the ids
 * Home shows today and returns the next order, or `null` when the edit is not
 * allowed: at least one service stays pinned, at most HOME_SERVICE_SLOTS, and
 * GoGoPass / More are never pinnable. Pure, so the rules are unit-tested.
 */
export function canPinMoreServices(pinned: readonly string[]): boolean {
  return pinned.length < HOME_SERVICE_SLOTS;
}

export function canUnpinService(pinned: readonly string[]): boolean {
  return pinned.length > 1;
}

export function pinService(
  pinned: readonly string[],
  id: string,
): readonly string[] | null {
  if (!isHomePinnableService(id) || pinned.includes(id) || !canPinMoreServices(pinned))
    return null;
  return [...pinned, id];
}

export function unpinService(
  pinned: readonly string[],
  id: string,
): readonly string[] | null {
  if (!pinned.includes(id) || !canUnpinService(pinned)) return null;
  return pinned.filter((pinnedId) => pinnedId !== id);
}

export function movePinnedService(
  pinned: readonly string[],
  id: string,
  direction: "up" | "down",
): readonly string[] | null {
  const from = pinned.indexOf(id);
  const to = direction === "up" ? from - 1 : from + 1;
  if (from < 0 || to < 0 || to >= pinned.length) return null;
  const next = [...pinned];
  next[from] = pinned[to];
  next[to] = id;
  return next;
}

/**
 * The order to save after an edit. `next` holds only the ids the member can
 * see today; a saved id that is not eligible right now (its flag is off, or
 * the member moved country) is kept, in its old position among the eligible
 * slots, so an edit never unpins it for good. It shows again on Home when it
 * becomes eligible. Invalid, duplicate and never-pinnable ids are dropped;
 * the storage layer bounds the list length.
 */
export function keepIneligiblePins(
  next: readonly string[],
  stored: readonly string[] | null | undefined,
  services: readonly CustomerServiceEntry[],
): readonly string[] {
  if (!stored || stored.length === 0) return next;
  const eligible = new Set(services.map((service) => service.id));
  const merged: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (seen.has(id) || !isHomePinnableService(id)) return;
    seen.add(id);
    merged.push(id);
  };
  let cursor = 0;
  for (const id of stored) {
    if (!eligible.has(id)) {
      if (!next.includes(id)) push(id);
      continue;
    }
    // An eligible slot: the edit decides which eligible id sits here now.
    if (cursor < next.length) push(next[cursor++]);
  }
  while (cursor < next.length) push(next[cursor++]);
  return merged;
}

export function serviceGroupTitle(id: ServiceGroupId, tc: Translate): string {
  switch (id) {
    case "shop":
      return tc("Shop and earn");
    case "rewards":
      return tc("Rewards");
    case "money":
      return tc("Money tools");
    default:
      return tc("Other services");
  }
}

export function serviceLabel(
  service: CustomerServiceEntry,
  tc: Translate,
): string {
  if (BRAND_LABEL_IDS.has(service.id)) return service.label;
  // The registry's "Invite Friends" has no Vietnamese; the v2 label does.
  if (service.id === "referral") return tc("Invite friends");
  return tc(service.label);
}

export function serviceDescription(id: string, tc: Translate): string | null {
  switch (id) {
    case "shop":
      return tc("Earn cashback at partner shops");
    case "travel":
      return tc("Cashback shops for trips and stays");
    case "deals":
      return tc("Coupons and codes from partner brands");
    case "quest":
      return tc("Complete quests to earn rewards");
    case "favorite":
      return tc("Shops you saved");
    case "golink":
      return tc("Paste a shop or product link to track cashback");
    case "membership":
      return tc("Manage your membership");
    case "gototrack":
      return tc("Spot supported shops so you don't miss cashback");
    case "spend":
      return tc("Track your spending");
    case "credit-score":
      return tc("See your rating score");
    case "referral":
      return tc("Share your invite link with friends");
    default:
      return null;
  }
}
