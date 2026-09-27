import {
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
): readonly CustomerServiceEntry[] {
  return resolveHomeCustomerServices(services).filter(
    (service) => service.id !== "more",
  );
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
