/**
 * Partial store-order fixtures for redesign render tests (#4261).
 * Amounts are integer minor units (satang), matching commerce API / mock.
 */
import type {
  AdminV2CommerceOrder,
  AdminV2OrderHistoryEntry,
} from "@gogocash/contracts";

const MEMBER = {
  kind: "member" as const,
  admin_id: null,
  label: null,
};
const SYSTEM = {
  kind: "system" as const,
  admin_id: null,
  label: null,
};
const ADMIN = {
  kind: "admin" as const,
  admin_id: "a1",
  label: "admin@gogocash.co",
};

function hist(
  step: AdminV2OrderHistoryEntry["step"],
  at: string,
  actor: AdminV2OrderHistoryEntry["actor"] = MEMBER,
  note: string | null = null,
): AdminV2OrderHistoryEntry {
  return { step, at, actor, note };
}

const EARBUDS = {
  product_id: "665f0c0ffee00000000000e1",
  variant_sku: "GH-EAR-001 · Black",
  quantity: 1,
  unit_amount: 149000,
  currency: "THB",
  title: "Wireless earbuds",
};

const TOTE = {
  product_id: "665f0c0ffee00000000000e2",
  variant_sku: "SM-TOTE-002 · One size",
  quantity: 1,
  unit_amount: 39000,
  currency: "THB",
  title: "Cotton tote bag",
};

function base(
  partial: Partial<AdminV2CommerceOrder> &
    Pick<
      AdminV2CommerceOrder,
      "_id" | "order_number" | "user_id" | "status" | "payment_status" | "items"
    >,
): AdminV2CommerceOrder {
  const total = partial.items.reduce(
    (sum, item) => sum + item.unit_amount * item.quantity,
    0,
  );
  return {
    currency: "THB",
    subtotal_amount: total,
    total_amount: total,
    payment_provider: "stripe",
    shipping_address: {},
    createdAt: "2026-10-28T04:00:00.000Z",
    updatedAt: "2026-10-28T04:10:00.000Z",
    __v: 0,
    memberName: { displayName: "somchai.k", source: "username" },
    history: [],
    ...partial,
  };
}

/** Paid, ready to pack — board 1A/1B primary row. */
export const FIXTURE_TO_PACK: AdminV2CommerceOrder = base({
  _id: "665f0c0ffee00000000000d1",
  order_number: "GG-100241",
  user_id: "665f0c0ffee00000000000a1",
  items: [EARBUDS],
  status: "paid",
  payment_status: "paid",
  paid_at: "2026-10-28T04:10:00.000Z",
  history: [
    hist("made", "2026-10-28T04:00:00.000Z"),
    hist("paid", "2026-10-28T04:10:00.000Z", SYSTEM),
  ],
});

/** Waiting for payment. */
export const FIXTURE_WAITING: AdminV2CommerceOrder = base({
  _id: "665f0c0ffee00000000000d2",
  order_number: "GG-100242",
  user_id: "665f0c0ffee00000000000a2",
  items: [TOTE],
  status: "pending_payment",
  payment_status: "pending",
  memberName: { displayName: "nok.p", source: "username" },
  createdAt: "2026-10-29T10:00:00.000Z",
  updatedAt: "2026-10-29T10:00:00.000Z",
  history: [hist("made", "2026-10-29T10:00:00.000Z")],
});

/** Packing in progress. */
export const FIXTURE_PACKING: AdminV2CommerceOrder = base({
  _id: "665f0c0ffee00000000000d6",
  order_number: "GG-100250",
  user_id: "665f0c0ffee00000000000a1",
  items: [{ ...EARBUDS, quantity: 2 }],
  status: "processing",
  payment_status: "paid",
  paid_at: "2026-10-27T08:00:00.000Z",
  history: [
    hist("made", "2026-10-27T07:50:00.000Z"),
    hist("paid", "2026-10-27T08:00:00.000Z", SYSTEM),
    hist("packing", "2026-10-27T12:00:00.000Z", ADMIN),
  ],
});

/** Sent. */
const FIXTURE_SENT: AdminV2CommerceOrder = base({
  _id: "665f0c0ffee00000000000d3",
  order_number: "GG-100198",
  user_id: "665f0c0ffee00000000000a1",
  items: [{ ...EARBUDS, quantity: 2 }],
  status: "fulfilled",
  payment_status: "paid",
  paid_at: "2026-10-22T03:00:00.000Z",
  fulfilled_at: "2026-10-24T03:00:00.000Z",
  admin_note: "Sent with Kerry, tracking TH123456789",
  history: [
    hist("made", "2026-10-22T02:00:00.000Z"),
    hist("paid", "2026-10-22T03:00:00.000Z", SYSTEM),
    hist("packing", "2026-10-23T03:00:00.000Z", ADMIN),
    hist(
      "sent",
      "2026-10-24T03:00:00.000Z",
      ADMIN,
      "Sent with Kerry, tracking TH123456789",
    ),
  ],
});

/** Refunded. */
const FIXTURE_REFUNDED: AdminV2CommerceOrder = base({
  _id: "665f0c0ffee00000000000d4",
  order_number: "GG-100175",
  user_id: "665f0c0ffee00000000000a2",
  items: [TOTE],
  status: "refunded",
  payment_status: "refunded",
  memberName: { displayName: "nok.p", source: "username" },
  paid_at: "2026-10-19T03:00:00.000Z",
  admin_note: "Item arrived damaged",
  history: [
    hist("made", "2026-10-19T02:30:00.000Z"),
    hist("paid", "2026-10-19T03:00:00.000Z", SYSTEM),
    hist("packing", "2026-10-19T15:00:00.000Z", ADMIN),
    hist("refunded", "2026-10-20T03:00:00.000Z", ADMIN, "Item arrived damaged"),
  ],
});

/** Cancelled after payment failed — red line on list. */
export const FIXTURE_PAYMENT_FAILED: AdminV2CommerceOrder = base({
  _id: "665f0c0ffee00000000000d5",
  order_number: "GG-100160",
  user_id: "665f0c0ffee00000000000a3",
  items: [TOTE],
  status: "cancelled",
  payment_status: "failed",
  memberName: { displayName: null, source: null },
  history: [
    hist("made", "2026-10-16T03:00:00.000Z"),
    hist("cancelled", "2026-10-16T03:30:00.000Z", SYSTEM),
  ],
});

/** Live API shape before #4255 ships history. */
export const FIXTURE_HISTORY_WAITING: AdminV2CommerceOrder = {
  ...FIXTURE_TO_PACK,
  _id: "665f0c0ffee00000000000d9",
  order_number: "GG-100299",
  history: undefined as unknown as AdminV2CommerceOrder["history"],
};

export const FIXTURE_LIST: AdminV2CommerceOrder[] = [
  FIXTURE_TO_PACK,
  FIXTURE_WAITING,
  FIXTURE_PACKING,
  FIXTURE_SENT,
  FIXTURE_REFUNDED,
  FIXTURE_PAYMENT_FAILED,
];
