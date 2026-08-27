export const COMPARE_KIT_SLUGS = [
  "seoul-5d-summer",
  "osaka-4d",
  "singapore-3d",
  "bali-4d",
  "phuket-3d",
  "chiangmai-3d",
  "pattaya-2d",
  "bangkok-weekend",
] as const;

export type CompareKitSlug = (typeof COMPARE_KIT_SLUGS)[number];

export type CompareKitMode = "air" | "ground" | "in_city";

export type CompareKitRowKind =
  | "leave_home"
  | "flight"
  | "stay"
  | "activity"
  | "transfer"
  | "packing"
  | "local"
  | "return_home"
  | "exclusion";

export type CompareKitRow = {
  readonly id: string;
  readonly kind: CompareKitRowKind;
  readonly window: string;
  readonly title: string;
  readonly url?: string;
};

export type CompareKit = {
  readonly slug: CompareKitSlug;
  readonly title: string;
  readonly subtitle: string;
  readonly destination: string;
  readonly days: number;
  readonly mode: CompareKitMode;
  readonly rows: readonly CompareKitRow[];
};

const TRIP = "https://www.trip.com";
const AGODA = "https://www.agoda.com";
const KLOOK = "https://www.klook.com/en-TH";
const SHOPEE = "https://shopee.co.th";
const LAZADA = "https://www.lazada.co.th";

function tripFlights(fromCity: string, toCity: string): string {
  return `${TRIP}/flights/${fromCity}-to-${toCity}/`;
}

function agodaCity(slug: string): string {
  return `${AGODA}/city/${slug}.html`;
}

function klookCity(path: string): string {
  return `${KLOOK}/city/${path}`;
}

function shopeeSearch(keyword: string): string {
  return `${SHOPEE}/search?keyword=${encodeURIComponent(keyword)}`;
}

function lazadaSearch(keyword: string): string {
  return `${LAZADA}/catalog/?q=${encodeURIComponent(keyword)}`;
}

function row(
  kind: CompareKitRowKind,
  window: string,
  title: string,
  url?: string,
): CompareKitRow {
  const id = `${kind}-${window}-${title}`.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return url ? { id, kind, window, title, url } : { id, kind, window, title };
}

const LEAVE_INTL = "Leave home for the airport (3.5 hours before an international flight)";
const LEAVE_DOM = "Leave home for the airport (2.5 hours before a domestic flight)";
const RETURN_HOME = "Land and go home";
const PACKING_WINDOW = "T-7 packing";
const GRAB_WINDOW = "T-1 evening";
const GRAB_TITLE = "Grab or taxi to the airport — unranked unless a catalog partner exists";

function airKit(
  slug: CompareKitSlug,
  title: string,
  subtitle: string,
  destination: string,
  days: number,
  flightUrl: string,
  hotelUrl: string,
  activityUrl: string,
  packingKeyword: string,
  places: readonly string[],
  extras: readonly CompareKitRow[] = [],
  options: { leave?: "dom" | "intl"; flightWindow?: string } = {},
): CompareKit {
  const nights = days - 1;
  const placeRows = places.map((place, index) =>
    row("activity", `Day ${index + 1}`, place, activityUrl),
  );
  const leave = options.leave === "dom" ? LEAVE_DOM : LEAVE_INTL;
  const flightWindow = options.flightWindow ?? "T-60 to T-30";
  return {
    slug,
    title,
    subtitle,
    destination,
    days,
    mode: "air",
    rows: [
      row("leave_home", "Day 0", leave),
      row("flight", flightWindow, "Book flights — search only, no invented fares", flightUrl),
      row(
        "stay",
        "T-30 to T-14",
        `Book hotel (${nights} night${nights === 1 ? "" : "s"})`,
        hotelUrl,
      ),
      row("activity", "T-14 to T-7", "Book activities that sell out", activityUrl),
      row("transfer", "T-7", "eSIM and airport transfer", activityUrl),
      row("packing", PACKING_WINDOW, "Pre-trip shop on Shopee", shopeeSearch(packingKeyword)),
      row("packing", PACKING_WINDOW, "Pre-trip shop on Lazada", lazadaSearch(packingKeyword)),
      row("local", GRAB_WINDOW, GRAB_TITLE),
      ...placeRows,
      ...extras,
      row("return_home", `Day ${days}`, RETURN_HOME),
    ],
  };
}

const KITS: readonly CompareKit[] = [
  airKit(
    "seoul-5d-summer",
    "Bangkok → Seoul, 5 days (summer)",
    "Leave home to return home. Summer booking window T-60 to T-30.",
    "Seoul",
    5,
    tripFlights("bangkok", "incheon"),
    agodaCity("seoul-kr"),
    klookCity("30-seoul-things-to-do/"),
    "korea snack",
    [
      "Gyeongbokgung, Bukchon, and Insadong",
      "N Seoul Tower and Myeongdong shop",
      "Hongdae and the Han River",
      "Dongdaemun souvenir run",
    ],
    [
      row(
        "packing",
        PACKING_WINDOW,
        "Olive Young / K-beauty if mintable",
        shopeeSearch("olive young"),
      ),
    ],
  ),
  airKit(
    "osaka-4d",
    "Bangkok → Osaka, 4 days",
    "Leave home to return home. No best-net on USJ, Disney, or JR.",
    "Osaka",
    4,
    tripFlights("bangkok", "osaka"),
    agodaCity("osaka-jp"),
    klookCity("2-osaka-things-to-do/"),
    "japan snack",
    [
      "Dotonbori",
      "Osaka Castle",
      "Kuromon Market",
      "Umeda and Shinsaibashi",
    ],
    [
      row("exclusion", "All days", "USJ, Disney, and JR are not ranked"),
    ],
  ),
  airKit(
    "singapore-3d",
    "Bangkok → Singapore, 3 days",
    "Leave home to return home.",
    "Singapore",
    3,
    tripFlights("bangkok", "singapore"),
    agodaCity("singapore-sg"),
    klookCity("6-singapore-things-to-do/"),
    "singapore snack",
    [
      "Marina Bay",
      "Gardens by the Bay",
      "Chinatown, Orchard, and hawker food",
    ],
  ),
  airKit(
    "bali-4d",
    "Bangkok → Bali, 4 days",
    "Leave home to return home.",
    "Bali",
    4,
    tripFlights("bangkok", "denpasar"),
    agodaCity("bali-id"),
    klookCity("3-bali-things-to-do/"),
    "bali souvenir",
    ["Ubud", "Canggu or Seminyak", "Temple and beach day"],
  ),
  airKit(
    "phuket-3d",
    "Bangkok → Phuket, 3 days",
    "Domestic air. Leave home to return home.",
    "Phuket",
    3,
    tripFlights("bangkok", "phuket"),
    agodaCity("phuket-th"),
    klookCity("32-phuket-things-to-do/"),
    "phuket souvenir",
    ["Old Town", "Patong or Kata", "Big Buddha and an island day-trip"],
    [],
    { leave: "dom", flightWindow: "T-45 to T-21" },
  ),
  {
    slug: "chiangmai-3d",
    title: "Bangkok → Chiang Mai, 3 days",
    subtitle: "Domestic air. Leave home to return home.",
    destination: "Chiang Mai",
    days: 3,
    mode: "air",
    rows: [
      row("leave_home", "Day 0", LEAVE_DOM),
      row(
        "flight",
        "T-45 to T-21",
        "Book flights — search only, no invented fares",
        tripFlights("bangkok", "chiang-mai"),
      ),
      row("stay", "T-30 to T-14", "Book hotel (2 nights)", agodaCity("chiang-mai-th")),
      row(
        "activity",
        "T-14 to T-7",
        "Book activities that sell out",
        klookCity("33-chiang-mai-things-to-do/"),
      ),
      row("packing", PACKING_WINDOW, "Pre-trip shop on Shopee", shopeeSearch("chiang mai")),
      row("local", GRAB_WINDOW, GRAB_TITLE),
      row("activity", "Day 1", "Old city", klookCity("33-chiang-mai-things-to-do/")),
      row("activity", "Day 2", "Sunday walking street and Nimman", klookCity("33-chiang-mai-things-to-do/")),
      row("activity", "Day 3", "Doi Suthep", klookCity("33-chiang-mai-things-to-do/")),
      row("return_home", "Day 3", RETURN_HOME),
    ],
  },
  {
    slug: "pattaya-2d",
    title: "Bangkok → Pattaya, 2 days",
    subtitle: "Ground from Bangkok. No flight row.",
    destination: "Pattaya",
    days: 2,
    mode: "ground",
    rows: [
      row("leave_home", "Day 0", "Leave home for Pattaya by ground"),
      row("stay", "T-14 to T-7", "Book hotel (1 night)", agodaCity("pattaya-th")),
      row(
        "activity",
        "T-14 to T-7",
        "Sanctuary of Truth or Nong Nooch",
        klookCity("55-pattaya-things-to-do/"),
      ),
      row("packing", PACKING_WINDOW, "Pre-trip shop on Shopee", shopeeSearch("beach")),
      row("activity", "Day 1", "Beach", klookCity("55-pattaya-things-to-do/")),
      row("return_home", "Day 2", RETURN_HOME),
    ],
  },
  {
    slug: "bangkok-weekend",
    title: "Bangkok weekend, 2–3 days",
    subtitle: "In-city stay and activities. No outbound flight.",
    destination: "Bangkok",
    days: 3,
    mode: "in_city",
    rows: [
      row("leave_home", "Day 0", "Start from home in Bangkok"),
      row("stay", "T-14 to T-7", "Book hotel (2 nights)", agodaCity("bangkok-th")),
      row(
        "activity",
        "T-14 to T-7",
        "Chatuchak or Iconsiam, Wat Arun or Wat Pho, riverside",
        klookCity("36-bangkok-things-to-do/"),
      ),
      row("packing", PACKING_WINDOW, "Pre-trip shop on Shopee", shopeeSearch("bangkok souvenir")),
      row("local", "All days", "Grab in the city — unranked unless a catalog partner exists"),
      row("return_home", "Day 3", RETURN_HOME),
    ],
  },
];

const KITS_BY_SLUG = new Map(KITS.map((kit) => [kit.slug, kit]));

export function listCompareKits(): readonly CompareKit[] {
  return KITS;
}

export function getCompareKit(slug: string): CompareKit | null {
  return KITS_BY_SLUG.get(slug as CompareKitSlug) ?? null;
}

export function compareKitHasFlightRow(kit: CompareKit): boolean {
  return kit.rows.some((item) => item.kind === "flight");
}

export function compareKitMintUrls(kit: CompareKit): string[] {
  return kit.rows
    .filter((item) => item.kind !== "exclusion" && item.url)
    .map((item) => item.url as string);
}
