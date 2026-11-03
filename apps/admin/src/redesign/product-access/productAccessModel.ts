import type {
  AppChromeView,
  ProductAccessGrantRow,
  ProductAccessMode,
  ProductAccessProduct,
  ProductAccessView,
} from "@/lib/api";
import { marketDisplayName, orderedMarketCodes } from "@/lib/marketFilter";

/**
 * Page 29, Members > Product access (#4215): the words and the small sums the
 * page draws. Wording from the boards `Access*.dc.html` (27 Oct 2026).
 */

/**
 * Every product-access read lives under this query key. On its own (exact) it
 * is the page's read of each product's mode and list count.
 */
export const PRODUCT_ACCESS_KEY = ["product-access"] as const;

/** The countries where each product is on (Markets owns them). */
export const COUNTRIES_KEY = [...PRODUCT_ACCESS_KEY, "countries"] as const;

/** The "Members it reaches" count, read each time the 1B question opens. */
export const REACH_KEY = [...PRODUCT_ACCESS_KEY, "summary"] as const;

/** One product's member list. Each answered read is an access-log row. */
export function grantsKey(product: ProductAccessProduct) {
  return [...PRODUCT_ACCESS_KEY, "grants", product] as const;
}

export const PRODUCTS: readonly ProductAccessProduct[] = ["spend", "compare"];

export const PRODUCT_NAME: Record<ProductAccessProduct, string> = {
  spend: "GoGoSpend",
  compare: "GoGoCompare",
};

export const PRODUCT_JOB: Record<ProductAccessProduct, string> = {
  spend: "Track daily spending in the app.",
  compare: "Compare one product's price across shops.",
};

/** The three choices in the board's order. */
export const MODE_CHOICES = [
  "Off",
  "Only members on the list",
  "Everyone",
] as const;

export type ModeChoice = (typeof MODE_CHOICES)[number];

export const MODE_LABEL: Record<ProductAccessMode, ModeChoice> = {
  off: "Off",
  allowlist: "Only members on the list",
  everyone: "Everyone",
};

export function modeForLabel(label: ModeChoice): ProductAccessMode {
  if (label === MODE_LABEL.everyone) return "everyone";
  if (label === MODE_LABEL.allowlist) return "allowlist";
  return "off";
}

/**
 * Where a product's app menu switch is live (Markets owns it; read only
 * here). Every country the matrix knows counts, in the Markets order.
 */
export type ProductCountries = {
  /** The names of the countries where it is on. */
  on: string[];
  offCount: number;
  total: number;
};

export function productCountries(
  chrome: AppChromeView["chrome"],
  product: ProductAccessProduct,
): ProductCountries {
  const codes = orderedMarketCodes(Object.keys(chrome));
  const on = codes.filter(
    (code) => chrome[code]?.features?.[product] === "live",
  );
  return {
    on: on.map((code) => marketDisplayName(code)),
    offCount: codes.length - on.length,
    total: codes.length,
  };
}

/** The grey entry after the green ones; null when no country is off. */
export function offCountriesLabel(countries: ProductCountries): string | null {
  const { on, offCount, total } = countries;
  if (offCount === 0) return null;
  if (on.length === 0) {
    return total === 1 ? "The one country" : `All ${total} countries`;
  }
  return offCount === 1
    ? "The other country"
    : `The other ${offCount} countries`;
}

/** "Thailand", "Thailand and Vietnam", "Thailand, Vietnam and Laos". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The price check safety brake as the board words it. `api_brake_on` is
 * `COMPARE_ENABLED=1` on the API: price checks run, so the brake is off.
 */
export function brakeWord(apiBrakeOn: boolean): "on" | "off" {
  return apiBrakeOn ? "off" : "on";
}

/** GoGoCompare's `api_brake_on`; GoGoSpend has no brake. */
export function apiBrakeFor(
  view: ProductAccessView,
  product: ProductAccessProduct,
): boolean | undefined {
  return product === "compare" ? view.compare.api_brake_on : undefined;
}

/**
 * The page's read with one product's mode as it was just saved, so the
 * choice shows the saved mode even when the read after the save fails.
 */
export function withMode(
  view: ProductAccessView,
  product: ProductAccessProduct,
  mode: ProductAccessMode,
): ProductAccessView {
  return product === "spend"
    ? { ...view, spend: { ...view.spend, mode } }
    : { ...view, compare: { ...view.compare, mode } };
}

/** How a listed member is named: the email, else the phone, else null. */
export function grantLabel(grant: ProductAccessGrantRow): string | null {
  return grant.email ?? grant.phone ?? null;
}

const COUNT = new Intl.NumberFormat("en-US");

/** A member count as the page draws it: "1,245". */
export function formatCount(value: number): string {
  return COUNT.format(value);
}

/**
 * The list read sends the newest 200 rows (`product-access.service.ts`), while
 * the heading counts every member. Null when every row is shown.
 */
export function listCutNote(shown: number, total: number): string | null {
  if (total <= shown) return null;
  return `Showing the newest ${formatCount(shown)} of ${formatCount(total)} members.`;
}

/** The HTTP status on an API client error, when it carries one. */
export function statusOf(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

/**
 * What the choice says while the 1B question's reads run. The question opens
 * once they have landed, with the number already in it.
 */
export const COUNTING = "Counting the members it reaches…";

/**
 * What the choice says while a question that leaves Everyone reads the
 * countries again (review r5 L2).
 */
export const READING = "Reading the countries where it is on…";

/** Where the "Members it reaches" number stands (BE-02, #4906). */
export type Reach =
  | { kind: "count"; value: number }
  /** 403: the admin does not see every country where it is on (R112). */
  | { kind: "refused"; words: string }
  /** 404: this API has no reach route yet. */
  | { kind: "waiting" }
  | { kind: "failed"; words: string };

function reachLine(reach: Reach): string {
  switch (reach.kind) {
    case "count":
      return `Members it reaches: ${formatCount(reach.value)}.`;
    case "refused":
      return `Members it reaches: not shown. ${reach.words}`;
    case "waiting":
      return "Members it reaches: waiting on the server.";
    case "failed":
      return `Members it reaches: could not count. ${reach.words}`;
  }
}

/**
 * The 1B question's one paragraph: who it opens to, how many, the list stays.
 * `apiBrakeOn` is GoGoCompare's `api_brake_on`: false means the safety brake
 * is on and `/compare/rank` answers 404, so no price check runs yet.
 */
export function everyoneConsequence(
  product: ProductAccessProduct,
  countriesOn: readonly string[],
  reach: Reach,
  apiBrakeOn?: boolean,
): string {
  const name = PRODUCT_NAME[product];
  const parts: string[] = [];
  if (countriesOn.length > 0) {
    parts.push(
      `Every member in ${joinNames(countriesOn)} can use ${name} at once.`,
      reachLine(reach),
    );
  } else if (product === "compare") {
    // `/compare/rank` lets guests in on Everyone with no country check, so
    // "nobody" would not be true here.
    parts.push(
      `${name} is switched on in no country, so no member can use it in the app until a country is switched on in Markets.`,
    );
  } else {
    parts.push(
      `${name} is switched on in no country, so nobody can use it until a country is switched on in Markets.`,
    );
  }
  if (product === "compare" && apiBrakeOn === false) {
    parts.push("Price checks stay stopped while the safety brake is on.");
  }
  if (product === "compare") {
    parts.push(
      countriesOn.length > 0
        ? "Visitors who are not signed in can use it too; they are not counted."
        : "Visitors who are not signed in can still use it; they are not counted.",
    );
  }
  parts.push(
    `The member list stays saved. Switch back to "${MODE_LABEL.allowlist}" to use it again.`,
  );
  return parts.join(" ");
}

/**
 * Who loses the product when it leaves Everyone for Off, or for a list with
 * nobody on it: on both the API lets no member in, and no visitor who is not
 * signed in either. On Everyone `/compare/rank` lets those visitors in with
 * no country check, so they lose GoGoCompare even where no country is on.
 * `countriesOn` is null when the countries could not be read again; the
 * words then say every member loses it, as with a country on (review r5 L2).
 */
function whoLosesIt(
  product: ProductAccessProduct,
  countriesOn: readonly string[] | null,
  who = "Every member",
): string {
  const name = PRODUCT_NAME[product];
  if (countriesOn !== null && countriesOn.length === 0) {
    const members = `${name} is switched on in no country, so no member can use it in the app now.`;
    return product === "compare"
      ? `${members} Visitors who are not signed in lose it at once.`
      : members;
  }
  return product === "compare"
    ? `${who} loses access to ${name} at once, and so do visitors who are not signed in.`
    : `${who} loses access to ${name} at once.`;
}

/**
 * The question before Everyone becomes Off (founder decision, 2 Nov 2026,
 * #4215 item 5): Off cuts every member off at once.
 */
export function offConsequence(
  product: ProductAccessProduct,
  countriesOn: readonly string[] | null,
): string {
  return `${whoLosesIt(product, countriesOn)} Nobody can use it until it is switched back on here. The member list stays saved.`;
}

/**
 * The question before Everyone becomes "Only members on the list" while the
 * list is empty (review r5 M2): an empty list lets nobody in, as Off does.
 * `inYourCountries`: the count covers only the admin's countries, as for a
 * region lead (#5302). Members elsewhere may be on the list and keep access,
 * so the words claim only the admin's countries (#5302 review r1 L1).
 */
export function emptyListConsequence(
  product: ProductAccessProduct,
  countriesOn: readonly string[] | null,
  inYourCountries = false,
): string {
  if (inYourCountries) {
    return `No member in your countries is on the list. ${whoLosesIt(
      product,
      countriesOn,
      "Every member in your countries",
    )} Only members added to the list can use it.`;
  }
  return `The list is empty. ${whoLosesIt(product, countriesOn)} Only members added to the list can use it.`;
}
