import type { TrackingLinkRow } from "@/types/adminModules";

export const FIXTURE_TRACKING_LINKS: TrackingLinkRow[] = [
  {
    id: "tl-1",
    userId: "68bf99fed9667685c1637608",
    email: "alice@example.com",
    source: "involve",
    offerId: 101,
    offerName: "Banana IT TH - CPS",
    deeplink: "https://invol.co/mock-alice-banana",
    clicks: 12,
    lastClickAt: "2026-10-28T08:15:00.000Z",
    createDate: "2026-09-01T02:41:00.000Z",
    updateDate: "2026-10-28T08:15:00.000Z",
  },
  {
    id: "tl-2",
    userId: "68bf99fed9667685c1637609",
    email: "bob@example.com",
    source: "optimise",
    offerId: 102,
    offerName: "Adidas TH - CPS",
    deeplink: "https://go.optimise.com/mock-bob-adidas",
    clicks: 3,
    lastClickAt: "2026-10-20T11:00:00.000Z",
    createDate: "2026-09-05T04:00:00.000Z",
    updateDate: "2026-10-20T11:00:00.000Z",
  },
  {
    id: "tl-3",
    userId: "u1",
    email: "carol@example.com",
    source: "involve_xtra_click",
    offerId: 103,
    offerName: "AirAsia Travel - CPS",
    deeplink: "https://invol.co/mock-carol-airasia",
    clicks: 1,
    lastClickAt: "",
    createDate: "2026-10-01T09:00:00.000Z",
    updateDate: "2026-10-01T09:00:00.000Z",
  },
];

export const FIXTURE_LOAD_ERROR = "Upstream timed out";
