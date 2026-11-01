import type {
  LandingRailAdmin,
  LandingRailsAdminResponse,
  Offer,
} from "@/types/api";

const offer = (id: string, name: string, logo = ""): Offer =>
  ({
    _id: id,
    offer_name: name,
    offer_name_display: name,
    logo_desktop: logo,
    logo_mobile: logo,
    logo: logo,
    status: true,
  }) as unknown as Offer;

const FIXTURE_OFFERS: Offer[] = [
  offer("offer-shopee", "Shopee TH", "/media/shopee.png"),
  offer("offer-lazada", "Lazada TH", "/media/lazada.png"),
  offer("offer-agoda", "Agoda", "/media/agoda.png"),
  offer("offer-traveloka", "Traveloka", "/media/traveloka.png"),
  offer("offer-watson", "Watsons", "/media/watson.png"),
  offer("offer-boots", "Boots", "/media/boots.png"),
];

function rail(
  partial: Pick<
    LandingRailAdmin,
    "railId" | "title" | "emoji" | "link" | "position" | "enabled"
  > & { brandIds: string[] },
): LandingRailAdmin {
  const brands = partial.brandIds.map((offerId) => ({ offerId, cashback: "" }));
  return {
    railId: partial.railId,
    title: partial.title,
    emoji: partial.emoji,
    link: partial.link,
    cardVariant: "brandLogoBadge",
    position: partial.position,
    enabled: partial.enabled,
    orderDesktop: [...partial.brandIds],
    orderMobile: [...partial.brandIds],
    brandsDesktop: brands,
    brandsMobile: brands,
  };
}

export const FIXTURE_RAILS: LandingRailAdmin[] = [
  rail({
    railId: "trending",
    title: "Hot deals",
    emoji: "🔥",
    link: "/brand",
    position: 0,
    enabled: true,
    brandIds: [
      "offer-shopee",
      "offer-lazada",
      "offer-agoda",
      "offer-traveloka",
      "offer-watson",
      "offer-boots",
    ],
  }),
  rail({
    railId: "travel",
    title: "Travel",
    emoji: "✈️",
    link: "/category/Travel",
    position: 1,
    enabled: true,
    brandIds: ["offer-agoda", "offer-traveloka"],
  }),
  rail({
    railId: "beauty",
    title: "Beauty",
    emoji: "💄",
    link: "/category/Health & Beauty",
    position: 2,
    enabled: false,
    brandIds: ["offer-watson"],
  }),
];

export const FIXTURE_RESPONSE: LandingRailsAdminResponse = {
  rails: FIXTURE_RAILS,
  items: FIXTURE_OFFERS,
  maxRails: 12,
  maxBrands: 30,
};

export const FIXTURE_EMPTY: LandingRailsAdminResponse = {
  rails: [],
  items: [],
  maxRails: 12,
  maxBrands: 30,
};
