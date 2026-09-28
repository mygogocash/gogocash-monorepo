/**
 * Mock-mode rows for GET /admin/tracking-links, in the API's own shape so the
 * admin client maps them exactly as it maps production responses (#2882).
 * Emails are example.com only; sample data must never hold a real address.
 */
export type MockTrackingLinkApiRow = {
  _id: string;
  user_id: string;
  email: string;
  source: string;
  offer_id: number;
  offer_name: string;
  deeplink: string;
  clicks: number;
  last_click_at: string | null;
  createdAt: string;
  updatedAt: string;
};

const SOURCES = ["involve", "involve_xtra_click", "optimise", "accesstrade"];
const OFFERS: [number, string][] = [
  [101, "Banana IT TH - CPS"],
  [102, "Adidas TH - CPS"],
  [103, "AirAsia Travel - CPS"],
  [104, "Banana IT TH Food - CPS"],
];

/** `u1` is the mock withdraw-detail user, so its Tracking links tab has rows. */
const MOCK_USERS: [string, string][] = [
  ["u1", "alice@example.com"],
  ["68bf99fed9667685c1637608", "user2@example.com"],
  ["68bf99fed9667685c1637609", "user3@example.com"],
];

export const MOCK_TRACKING_LINKS: MockTrackingLinkApiRow[] = Array.from(
  { length: 23 },
  (_, i) => {
    const [userId, email] = MOCK_USERS[i % MOCK_USERS.length];
    const [offerId, offerName] = OFFERS[i % OFFERS.length];
    const created = new Date(Date.UTC(2026, 8, 1 + i, 2, 41));
    const updated = new Date(created.getTime() + 3_600_000);
    const clicks = 1 + ((i * 7) % 40);
    return {
      _id: `mock-tracking-link-${i + 1}`,
      user_id: userId,
      email,
      source: SOURCES[i % SOURCES.length],
      offer_id: offerId,
      offer_name: offerName,
      deeplink: `https://invol.co/mock${i + 1}`,
      clicks,
      last_click_at: updated.toISOString(),
      createdAt: created.toISOString(),
      updatedAt: updated.toISOString(),
    };
  },
);
