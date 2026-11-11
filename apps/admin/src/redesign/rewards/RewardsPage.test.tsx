// @vitest-environment happy-dom
/**
 * Page 4, Rewards and compensation (#4373 slice 1): the drawn states 1A,
 * 1B and 1C, the greyed parts, who may give, and the money guards of the
 * one reward Give sends.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_MESSAGES,
  ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_MESSAGE,
  type AdminV2MemberLookupHit,
} from "@gogocash/contracts";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

import { formatDateTimeLine } from "../format";
import RewardsPage from "./RewardsPage";
import {
  MEMBER_A,
  MEMBER_B,
  MEMBER_FROZEN,
  MEMBER_UNKNOWN,
  REWARDS_SUMMARY,
  historyRow,
  lookupHit,
} from "./rewardsFixtures";

const mocks = vi.hoisted(() => ({
  createConversionReward: vi.fn(),
  getRewardHistory: vi.fn(),
  getRewardGivers: vi.fn(),
  getRewardsSummary: vi.fn(),
  lookupMember: vi.fn(),
}));

const session = vi.hoisted(() => ({
  status: "authenticated" as "authenticated" | "unauthenticated" | "loading",
  id: "admin-1",
  name: "admin.ad" as string | null,
}));

const perms = vi.hoisted(() => ({
  role: "super_admin" as string,
  apiRole: "superadmin" as string | undefined,
  isHq: true,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: session.status,
    data:
      session.status === "authenticated"
        ? { user: { id: session.id, name: session.name } }
        : null,
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: perms.role,
    apiRole: perms.apiRole,
    isHq: perms.isHq,
  }),
}));

vi.mock("@/lib/api", () => ({
  default: { createConversionReward: mocks.createConversionReward },
}));

vi.mock("@/lib/api/adminModulesApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/adminModulesApi")>();
  return {
    ...actual,
    getRewardHistory: mocks.getRewardHistory,
    getRewardGivers: mocks.getRewardGivers,
  };
});

vi.mock("@/lib/api/adminV2SharedApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/adminV2SharedApi")>();
  return {
    ...actual,
    getRewardsSummary: mocks.getRewardsSummary,
    lookupMember: mocks.lookupMember,
  };
});

// #4373 slice 2a: the list switch is reported off, so these tests keep the
// single Give (GiveList.test.tsx covers the list).
vi.mock("@/lib/api/featureStatusApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/featureStatusApi")>()),
  useFeatureStatus: () => ({
    data: [
      {
        key: "reward_list",
        label: "Give a list of rewards",
        enabled: false,
        whenOff: "",
      },
    ],
    isPending: false,
    isError: false,
  }),
}));

type User = ReturnType<typeof userEvent.setup>;

const BY_EMAIL = "member1@example.test";
const REASON = "LINE OA birthday giveaway winner";
const REFERENCE = "Campaign LINE-1014";
const EARLIER_AT = "2026-10-14T12:00:00.000Z";
const PENDING_KEY = "gogocash.admin.pendingRewardGrant.v1";
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const NO_GIVE =
  "Giving a reward needs a head-office Super Admin or the Accountant.";
const DONE_RECORD =
  "Given. 1 reward (30.00 THB) is in the member's wallet now. Logged as given by admin.ad.";
const DONE_CONVERSION = `${DONE_RECORD} The server kept it as a conversion named by the reason, without its type or reference.`;
const COMPENSATION =
  "Compensation must name its order. Give it from the member's page with Add extra cashback, type Compensation. A compensation with no order comes here once the server allows it.";
const TICKET_INVALID =
  ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_MESSAGES.COMPENSATION_TICKET_INVALID;
const TICKET = "CS-2041";
const NO_ANSWER =
  "Couldn't reach the server. Check your connection and try again.";
const EMPTY_LIST = {
  data: [],
  meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
};

const LOOKUPS: Record<string, AdminV2MemberLookupHit> = {
  [MEMBER_A]: lookupHit(MEMBER_A, "somchai.k"),
  [MEMBER_B]: lookupHit(MEMBER_B, "twin.a"),
  [MEMBER_FROZEN]: lookupHit(MEMBER_FROZEN, "nok.p", {
    walletFrozen: true,
    walletFrozenAt: "2026-10-20T04:00:00.000Z",
  }),
  [BY_EMAIL]: lookupHit(MEMBER_A, "somchai.k", { matchedBy: "email" }),
};

/** The reward record the API answers with its switch on. */
function recordAnswer(key: string, overrides: Record<string, unknown> = {}) {
  return {
    record: "wallet_adjustment",
    _id: "665f0c0ffee0d00000000001",
    idempotency_key: key,
    admin_id: "admin-1",
    type: "credit",
    amount: 30,
    currency: "THB",
    user_id: MEMBER_A,
    reward_kind: "giveaway",
    reason: REASON,
    reference: REFERENCE,
    ...overrides,
  };
}

/** The approved conversion the API answers with its switch off. */
function conversionAnswer(key: string) {
  return {
    _id: "665f0c0ffee0c00000000001",
    provider_conversion_id: "admin-reward:cccccccc",
    conversion_status: "approved",
    reward_idempotency_key: key,
    reward_idempotency_actor_id: "admin-1",
    quest_synthetic_reward: true,
    payout: 30,
    currency: "THB",
    adv_sub1: REASON,
    adv_sub2: REASON,
    user_id: MEMBER_A,
  };
}

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <RewardsPage />
    </QueryClientProvider>,
  );
}

const form = () => screen.getByRole("region", { name: "Member and reward" });
const card = () => screen.getByRole("region", { name: "Ready to give" });
const reviewButton = () =>
  within(form()).getByRole("button", { name: "Review reward" });
const giveButton = () =>
  within(card()).getByRole("button", { name: "Give 1 reward" });
const tick = () =>
  within(card()).getByRole("checkbox", { name: /I checked the member/ });

async function typeMember(user: User, id: string) {
  await user.type(
    within(form()).getByRole("textbox", { name: "Member ID" }),
    id,
  );
}

async function fillSettings(
  user: User,
  options: { kind?: string; amount?: string; reference?: string } = {},
) {
  const { kind = "giveaway", amount = "30", reference = REFERENCE } = options;
  await user.selectOptions(
    within(form()).getByRole("combobox", { name: "Type" }),
    kind,
  );
  if (reference) {
    await user.type(
      within(form()).getByRole("textbox", { name: "Reference (optional)" }),
      reference,
    );
  }
  await user.type(
    within(form()).getByRole("textbox", { name: "Amount" }),
    amount,
  );
  await user.type(
    within(form()).getByRole("textbox", { name: "Reason" }),
    REASON,
  );
}

/** Member A found, the settings filled, reviewed and ticked. */
async function readyToGive(user: User) {
  await typeMember(user, MEMBER_A);
  await within(form()).findByText("Member found by member ID.");
  await fillSettings(user);
  await waitFor(() => expect(reviewButton()).toBeEnabled());
  await user.click(reviewButton());
  await user.click(tick());
}

type FirstAnswer = (key: string) => Promise<unknown>;

const UNSURE_CASES: ReadonlyArray<[string, FirstAnswer, RegExp]> = [
  [
    "no answer",
    () => Promise.reject(Object.assign(new Error(NO_ANSWER), { status: 0 })),
    /Couldn't reach the server/,
  ],
  [
    "a 409 with no known code",
    () =>
      Promise.reject(
        Object.assign(new Error("Idempotency conflict"), { status: 409 }),
      ),
    /Idempotency conflict/,
  ],
  [
    "a 200 that does not prove the reward",
    (key) => Promise.resolve(recordAnswer(key, { admin_id: "admin-2" })),
    /did not prove the staged reward command/,
  ],
];

const REFUSALS: ReadonlyArray<[number, string, string]> = [
  [
    403,
    "MEMBER_WALLET_FROZEN",
    "This member's wallet is frozen. Unfreeze it before giving a reward. Nothing was credited.",
  ],
  [
    403,
    "MEMBER_ACCOUNT_CLOSED",
    "This member's account is closed or is being deleted. Nothing was credited.",
  ],
  [
    400,
    "REWARD_OVER_CAP",
    "A reward can be at most 10,000.00 THB. Nothing was credited.",
  ],
];

const ROLES: ReadonlyArray<[string, string, string, boolean, boolean]> = [
  ["a support editor", "editor", "support", true, false],
  ["an Admin (approver)", "admin", "approver", true, false],
  ["a country-scoped Super Admin", "super_admin", "superadmin", false, false],
  ["a head-office Super Admin", "super_admin", "superadmin", true, true],
  ["a head-office Accountant", "accountant", "accountant", true, true],
];

const MERGED =
  "This account was merged into another account, so nothing was changed. Use the account it was merged into.";
const HQ_ONLY = "Minting stays HQ-only.";
const ACTOR =
  "The signed-in admin changed after this reward was reviewed. Review it again before submitting.";
const SIGNED_OUT = "Your session has ended. Sign in again.";
const MORE_MEMBERS = "More members in one list, given with one tick.";

/** A refusal as `apiClient` throws it: the server's words, the status, a code when sent. */
function refused(words: string, status: number, code?: string) {
  return Object.assign(new Error(words), code ? { status, code } : { status });
}

const RETRY_KEEPS_CASES: ReadonlyArray<[string, Error]> = [
  ["401", refused(SIGNED_OUT, 401)],
  ["403 with no code", refused(HQ_ONLY, 403)],
  [
    "403 MEMBER_WALLET_FROZEN (#5410)",
    refused(
      "This member's wallet is frozen. Unfreeze it before giving a reward. Nothing was credited.",
      403,
      "MEMBER_WALLET_FROZEN",
    ),
  ],
  [
    "403 MEMBER_ACCOUNT_CLOSED (#5410)",
    refused(
      "This member's account is closed or is being deleted. Nothing was credited.",
      403,
      "MEMBER_ACCOUNT_CLOSED",
    ),
  ],
  [
    "409 ADMIN_ACTOR_PRECONDITION_FAILED",
    refused(ACTOR, 409, "ADMIN_ACTOR_PRECONDITION_FAILED"),
  ],
  ["409 MEMBER_ACCOUNT_MERGED", refused(MERGED, 409, "MEMBER_ACCOUNT_MERGED")],
];

const FIRST_SURE_CASES: ReadonlyArray<[string, Error]> = [
  ["401", refused(SIGNED_OUT, 401)],
  ["403 with no code", refused(HQ_ONLY, 403)],
];

describe("RewardsPage (#4373 slice 1)", () => {
  beforeEach(() => {
    session.status = "authenticated";
    session.id = "admin-1";
    session.name = "admin.ad";
    perms.role = "super_admin";
    perms.apiRole = "superadmin";
    perms.isHq = true;
    mocks.createConversionReward.mockReset();
    mocks.getRewardHistory.mockReset();
    mocks.getRewardHistory.mockImplementation(async () => EMPTY_LIST);
    mocks.getRewardGivers.mockReset();
    mocks.getRewardGivers.mockResolvedValue([]);
    mocks.getRewardsSummary.mockReset();
    mocks.getRewardsSummary.mockResolvedValue({ summary: REWARDS_SUMMARY });
    mocks.lookupMember.mockReset();
    mocks.lookupMember.mockImplementation(async (q: string) => {
      const member = LOOKUPS[q.trim().toLowerCase()];
      return member
        ? { member, ambiguous: false }
        : { member: null, ambiguous: false };
    });
    window.localStorage.clear();
    Object.defineProperty(window.navigator, "locks", {
      configurable: true,
      value: {
        request: vi.fn(
          async (
            _name: string,
            _options: LockOptions,
            task: () => Promise<unknown>,
          ) => task(),
        ),
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("1A Rewards: the frames from the server, the give form with the paid date and time greyed, and Given rewards", async () => {
    renderPage();
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Rewards and compensation",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Give members a giveaway, a prize or compensation. Each goes to their wallet and is logged with who gave it and why.",
      ),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("Given in October 2026"),
    ).toBeInTheDocument();
    expect(screen.getByText("620.00")).toBeInTheDocument();
    expect(screen.getByText("5 rewards · 5 members")).toBeInTheDocument();
    expect(screen.getByText("Given in 2026")).toBeInTheDocument();
    expect(screen.getByText("14,870.00")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Prizes/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(
      screen.getByText(
        "Also given in USD: 0.00 USD in October 2026, 25.50 USD in 2026.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Give a reward" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/^A reward goes into the member's wallet now/),
    ).toBeInTheDocument();
    const region = form();
    for (const name of [
      "Member ID",
      "Reference (optional)",
      "Amount",
      "Reason",
    ]) {
      expect(within(region).getByRole("textbox", { name })).toBeInTheDocument();
    }
    expect(within(region).getByRole("combobox", { name: "Type" })).toHaveValue(
      "",
    );
    expect(
      within(region).getByRole("combobox", { name: "Currency" }),
    ).toHaveValue("THB");
    expect(
      within(region).getByRole("textbox", { name: "Given by" }),
    ).toHaveValue("admin.ad (you)");
    expect(
      within(region).queryByRole("textbox", { name: "Paid date" }),
    ).toBeNull();
    expect(
      within(region).queryByRole("textbox", { name: "Paid time" }),
    ).toBeNull();
    expect(within(region).getAllByText("Waiting on the server")).toHaveLength(
      1,
    );
    expect(reviewButton()).toBeDisabled();
    expect(screen.queryByRole("region", { name: "Ready to give" })).toBeNull();
    expect(screen.queryByText("This browser's receipts")).toBeNull();
    expect(
      await screen.findByRole("heading", { name: "Given rewards" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("search", { name: "Search given rewards" }),
    ).toBeInTheDocument();
  });

  it("1C Member ID check: found at 24 characters with no Find button, then Review waits for a type, an amount and a reason", async () => {
    const user = userEvent.setup();
    renderPage();
    await typeMember(user, MEMBER_A);
    expect(
      await within(form()).findByText("Member found by member ID."),
    ).toBeInTheDocument();
    expect(within(form()).getByText("somchai.k")).toBeInTheDocument();
    expect(mocks.lookupMember).toHaveBeenLastCalledWith(MEMBER_A);
    expect(within(form()).queryByRole("button", { name: /find/i })).toBeNull();
    expect(reviewButton()).toBeDisabled();
    await fillSettings(user);
    expect(reviewButton()).toBeEnabled();
  });

  it("1C Member ID check: not found keeps Review off", async () => {
    const user = userEvent.setup();
    renderPage();
    await typeMember(user, MEMBER_UNKNOWN);
    expect(
      await within(form()).findByText(
        "No member with this member ID, email or phone. Check it and try again.",
      ),
    ).toBeInTheDocument();
    await fillSettings(user);
    expect(reviewButton()).toBeDisabled();
  });

  it("1C Member ID check: a frozen wallet shows the Freeze pill and keeps Review off", async () => {
    const user = userEvent.setup();
    renderPage();
    await typeMember(user, MEMBER_FROZEN);
    expect(
      await within(form()).findByText(
        /^Wallet frozen since .+\. Can't receive rewards\.$/,
      ),
    ).toBeInTheDocument();
    expect(within(form()).getByText("Freeze")).toBeInTheDocument();
    await fillSettings(user);
    expect(reviewButton()).toBeDisabled();
  });

  it("a member found by email keeps Review off: rewards go by member ID", async () => {
    const user = userEvent.setup();
    renderPage();
    await typeMember(user, BY_EMAIL);
    expect(
      await within(form()).findByText("Member found by email."),
    ).toBeInTheDocument();
    expect(
      await within(form()).findByText(
        "Rewards go by member ID. Paste the 24-character member ID from their profile.",
      ),
    ).toBeInTheDocument();
    await fillSettings(user);
    expect(reviewButton()).toBeDisabled();
  });

  it("Compensation shows the rule before review and keeps Review off", async () => {
    const user = userEvent.setup();
    renderPage();
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    await fillSettings(user, { kind: "compensation" });
    expect(within(form()).getByText(COMPENSATION)).toBeInTheDocument();
    expect(
      within(form()).getByRole("checkbox", { name: "Not for an order" }),
    ).not.toBeChecked();
    expect(
      within(form()).queryByRole("textbox", { name: "Ticket reference" }),
    ).toBeNull();
    expect(reviewButton()).toBeDisabled();
    await user.selectOptions(
      within(form()).getByRole("combobox", { name: "Type" }),
      "prize",
    );
    expect(within(form()).queryByText(COMPENSATION)).toBeNull();
    expect(
      within(form()).queryByRole("checkbox", { name: "Not for an order" }),
    ).toBeNull();
    expect(reviewButton()).toBeEnabled();
  });

  it("a compensation not for an order hides the order fields, checks the ticket, and sends the mark", async () => {
    mocks.createConversionReward.mockImplementation(
      async (payload: { reference?: string }, key: string) =>
        recordAnswer(key, {
          reward_kind: "compensation",
          reason: REASON,
          reference: payload.reference,
          not_for_order: true,
        }),
    );
    const user = userEvent.setup();
    renderPage();
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    await user.selectOptions(
      within(form()).getByRole("combobox", { name: "Type" }),
      "compensation",
    );
    await user.click(
      within(form()).getByRole("checkbox", { name: "Not for an order" }),
    );
    expect(within(form()).queryByText(COMPENSATION)).toBeNull();
    expect(
      within(form()).queryByRole("textbox", {
        name: /Partner|Shop offer|Order number/,
      }),
    ).toBeNull();
    const ticket = within(form()).getByRole("textbox", {
      name: "Ticket reference",
    });
    const edges: ReadonlyArray<[string, string | null]> = [
      ["12", TICKET_INVALID],
      [`1${"a".repeat(100)}`, TICKET_INVALID],
      ["no-digit", TICKET_INVALID],
      [TICKET, null],
    ];
    for (const [value, message] of edges) {
      fireEvent.change(ticket, { target: { value } });
      if (message) {
        expect(within(form()).getByText(message)).toBeInTheDocument();
        expect(reviewButton()).toBeDisabled();
      } else {
        expect(within(form()).queryByText(TICKET_INVALID)).toBeNull();
      }
    }
    // A one-line input cannot hold a line break, so a pasted newline is
    // dropped before the ticket rule runs. The model still refuses one.
    fireEvent.change(ticket, { target: { value: "CS-\n2041" } });
    expect(ticket).toHaveValue("CS-2041");
    expect(within(form()).queryByText(TICKET_INVALID)).toBeNull();
    await user.type(
      within(form()).getByRole("textbox", { name: "Amount" }),
      "30",
    );
    await user.type(
      within(form()).getByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await waitFor(() => expect(reviewButton()).toBeEnabled());
    await user.click(reviewButton());
    await user.click(tick());
    await user.click(giveButton());
    expect(await screen.findByText(/^Given\. 1 reward/)).toBeInTheDocument();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
    expect(mocks.createConversionReward.mock.calls[0][0]).toEqual({
      reward_type: REASON,
      reward_amount: 30,
      reward_currency: "THB",
      user: MEMBER_A,
      reward_kind: "compensation",
      reason: REASON,
      reference: TICKET,
      not_for_order: true,
    });
    const sent = mocks.createConversionReward.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(sent).not.toHaveProperty("order_partner");
    expect(sent).not.toHaveProperty("order_shop_offer_id");
    expect(sent).not.toHaveProperty("order_number");
  });

  it("503 COMPENSATION_NOT_FOR_ORDER_OFF releases the key so the next reward is not blocked", async () => {
    mocks.createConversionReward
      .mockRejectedValueOnce(
        Object.assign(new Error("unavailable"), {
          status: 503,
          code: "COMPENSATION_NOT_FOR_ORDER_OFF",
        }),
      )
      .mockImplementation(
        async (
          payload: {
            reward_amount?: number;
            reward_kind?: string;
            reason?: string;
            reference?: string;
          },
          key: string,
        ) =>
          recordAnswer(key, {
            amount: payload.reward_amount,
            reward_kind: payload.reward_kind ?? "giveaway",
            reason: payload.reason ?? REASON,
            reference: payload.reference ?? REFERENCE,
          }),
      );
    const user = userEvent.setup();
    renderPage();
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    await user.selectOptions(
      within(form()).getByRole("combobox", { name: "Type" }),
      "compensation",
    );
    await user.click(
      within(form()).getByRole("checkbox", { name: "Not for an order" }),
    );
    fireEvent.change(
      within(form()).getByRole("textbox", { name: "Ticket reference" }),
      { target: { value: TICKET } },
    );
    await user.type(
      within(form()).getByRole("textbox", { name: "Amount" }),
      "30",
    );
    await user.type(
      within(form()).getByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await waitFor(() => expect(reviewButton()).toBeEnabled());
    await user.click(reviewButton());
    await user.click(tick());
    await user.click(giveButton());
    const refused = await screen.findByRole("alert");
    expect(refused).toHaveTextContent(
      ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_MESSAGE,
    );
    expect(refused).not.toHaveTextContent("It may have been given.");
    expect(window.localStorage.getItem(PENDING_KEY)).toBeNull();
    expect(screen.queryByRole("region", { name: "Ready to give" })).toBeNull();
    await user.selectOptions(
      within(form()).getByRole("combobox", { name: "Type" }),
      "giveaway",
    );
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    const amount = within(form()).getByRole("textbox", { name: "Amount" });
    await user.clear(amount);
    await user.type(amount, "31");
    await waitFor(() => expect(reviewButton()).toBeEnabled());
    await user.click(reviewButton());
    await user.click(tick());
    await user.click(giveButton());
    expect(
      await screen.findByText(/^Given\. 1 reward \(31\.00 THB\)/),
    ).toBeInTheDocument();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(2);
    expect(mocks.createConversionReward.mock.calls[1][0]).toMatchObject({
      reward_kind: "giveaway",
      reward_amount: 31,
    });
  });

  it.each([
    ["a generic 503", { status: 503, code: "SERVICE_UNAVAILABLE" }],
    ["a timeout", { status: 0 }],
  ] as const)(
    "%s on a marked compensation keeps the key",
    async (_name, failure) => {
      mocks.createConversionReward.mockRejectedValueOnce(
        Object.assign(new Error(NO_ANSWER), failure),
      );
      const user = userEvent.setup();
      renderPage();
      await typeMember(user, MEMBER_A);
      await within(form()).findByText("Member found by member ID.");
      await user.selectOptions(
        within(form()).getByRole("combobox", { name: "Type" }),
        "compensation",
      );
      await user.click(
        within(form()).getByRole("checkbox", { name: "Not for an order" }),
      );
      fireEvent.change(
        within(form()).getByRole("textbox", { name: "Ticket reference" }),
        { target: { value: TICKET } },
      );
      await user.type(
        within(form()).getByRole("textbox", { name: "Amount" }),
        "30",
      );
      await user.type(
        within(form()).getByRole("textbox", { name: "Reason" }),
        REASON,
      );
      await waitFor(() => expect(reviewButton()).toBeEnabled());
      await user.click(reviewButton());
      await user.click(tick());
      await user.click(giveButton());
      const alert = await within(card()).findByRole("alert");
      expect(alert).toHaveTextContent("It may have been given.");
      expect(
        JSON.parse(window.localStorage.getItem(PENDING_KEY) ?? "{}"),
      ).toEqual(expect.objectContaining({ status: "pending" }));
      expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps Review off above the cap, read from the text in whole satang", async () => {
    const user = userEvent.setup();
    renderPage();
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    await fillSettings(user, { amount: "10000.01" });
    expect(
      within(form()).getByText("A reward can be at most 10,000.00 THB."),
    ).toBeInTheDocument();
    expect(reviewButton()).toBeDisabled();
    const amount = within(form()).getByRole("textbox", { name: "Amount" });
    await user.clear(amount);
    await user.type(amount, "10000");
    expect(reviewButton()).toBeEnabled();
  });

  it("warns, without blocking, when the member already got the same reference", async () => {
    mocks.getRewardHistory.mockImplementation(
      async (params?: { user?: string }) =>
        params?.user
          ? {
              data: [
                historyRow({ reference: REFERENCE, given_at: EARLIER_AT }),
              ],
              meta: { total: 1, page: 1, limit: 100, totalPages: 1 },
            }
          : EMPTY_LIST,
    );
    const user = userEvent.setup();
    renderPage();
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    await fillSettings(user);
    expect(
      await within(form()).findByText(
        `somchai.k already got ${REFERENCE} on ${formatDateTimeLine(EARLIER_AT)}. Check before giving it again.`,
      ),
    ).toBeInTheDocument();
    expect(mocks.getRewardHistory).toHaveBeenCalledWith({
      user: MEMBER_A,
      q: REFERENCE,
      limit: 100,
    });
    expect(reviewButton()).toBeEnabled();
  });

  it("Review pins the member: Give acts only on the member that was checked", async () => {
    mocks.createConversionReward.mockImplementation(
      async (_payload: unknown, key: string) => recordAnswer(key),
    );
    const user = userEvent.setup();
    renderPage();
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    await fillSettings(user);
    await user.click(reviewButton());
    expect(within(card()).getByText(MEMBER_A)).toBeInTheDocument();
    expect(
      within(form()).getByRole("textbox", { name: "Member ID" }),
    ).toHaveValue("");
    await typeMember(user, MEMBER_B);
    await within(form()).findByText("Member found by member ID.");
    expect(reviewButton()).toBeDisabled();
    expect(within(card()).queryByText(MEMBER_B)).toBeNull();
    await user.click(tick());
    await user.click(giveButton());
    expect(await screen.findByText(DONE_RECORD)).toBeInTheDocument();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
    expect(mocks.createConversionReward.mock.calls[0][0]).toMatchObject({
      user: MEMBER_A,
    });
  });

  it("sends Type, Reference and Reason, the reason naming the reward, for the signed-in admin", async () => {
    mocks.createConversionReward.mockImplementation(
      async (_payload: unknown, key: string) => conversionAnswer(key),
    );
    const user = userEvent.setup();
    renderPage();
    await readyToGive(user);
    await user.click(giveButton());
    expect(await screen.findByText(DONE_CONVERSION)).toBeInTheDocument();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
    const [payload, key, ownerId] = mocks.createConversionReward.mock.calls[0];
    expect(payload).toEqual({
      reward_type: REASON,
      reward_amount: 30,
      reward_currency: "THB",
      user: MEMBER_A,
      reward_kind: "giveaway",
      reason: REASON,
      reference: REFERENCE,
    });
    expect(key).toMatch(/^admin-reward:[A-Za-z0-9._:-]+$/);
    expect(ownerId).toBe("admin-1");
  });

  it("1B Rewards given: done shows only after the server's answer, once Given rewards and the totals are read again", async () => {
    let answer: () => void = () => undefined;
    mocks.createConversionReward.mockImplementation(
      (_payload: unknown, key: string) =>
        new Promise((resolve) => {
          answer = () => resolve(recordAnswer(key));
        }),
    );
    const user = userEvent.setup();
    renderPage();
    await readyToGive(user);
    await user.click(giveButton());
    await waitFor(() =>
      expect(mocks.createConversionReward).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByText(/^Given\. 1 reward/)).toBeNull();
    expect(card()).toBeInTheDocument();
    const listReads = mocks.getRewardHistory.mock.calls.length;
    const totalReads = mocks.getRewardsSummary.mock.calls.length;
    await act(async () => {
      answer();
    });
    expect(await screen.findByText(DONE_RECORD)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Ready to give" })).toBeNull();
    expect(mocks.getRewardHistory.mock.calls.length).toBeGreaterThan(listReads);
    expect(mocks.getRewardsSummary.mock.calls.length).toBeGreaterThan(
      totalReads,
    );
    expect(screen.getByText("Confirmed server receipt")).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("two presses of Give 1 reward before a re-render send one request", async () => {
    mocks.createConversionReward.mockImplementation(
      async (_payload: unknown, key: string) => recordAnswer(key),
    );
    const user = userEvent.setup();
    renderPage();
    await readyToGive(user);
    const action = giveButton();
    // One act: both clicks land before React re-renders the button as off.
    act(() => {
      fireEvent.click(action);
      fireEvent.click(action);
    });
    expect(await screen.findByText(DONE_RECORD)).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
  });

  it.each(UNSURE_CASES)(
    "%s: the card stays, says it may have been given, and the next press replays the same key",
    async (_name, first, words) => {
      mocks.createConversionReward
        .mockImplementationOnce((_payload: unknown, key: string) => first(key))
        .mockImplementationOnce(async (_payload: unknown, key: string) =>
          recordAnswer(key),
        );
      const user = userEvent.setup();
      renderPage();
      await readyToGive(user);
      await user.click(giveButton());
      const alert = await within(card()).findByRole("alert");
      expect(alert).toHaveTextContent(words);
      expect(alert).toHaveTextContent("It may have been given.");
      expect(document.activeElement).not.toBe(document.body);
      expect(
        JSON.parse(window.localStorage.getItem(PENDING_KEY) ?? "{}"),
      ).toEqual(expect.objectContaining({ status: "pending" }));
      await user.click(tick());
      await user.click(giveButton());
      expect(await screen.findByText(DONE_RECORD)).toBeInTheDocument();
      expect(mocks.createConversionReward).toHaveBeenCalledTimes(2);
      expect(mocks.createConversionReward.mock.calls[1][1]).toBe(
        mocks.createConversionReward.mock.calls[0][1],
      );
    },
  );

  it("a different reward waits while an earlier one has no answer", async () => {
    mocks.createConversionReward.mockRejectedValueOnce(
      Object.assign(new Error(NO_ANSWER), { status: 0 }),
    );
    const user = userEvent.setup();
    renderPage();
    await readyToGive(user);
    await user.click(giveButton());
    expect(await within(card()).findByRole("alert")).toHaveTextContent(
      "It may have been given.",
    );
    await user.click(
      within(card()).getByRole("button", { name: "Clear list" }),
    );
    // #5377 item 3: the pending reward shows at once, without a remount.
    const pending = await screen.findByRole("region", {
      name: "Waiting for an answer",
    });
    expect(within(pending).getByText(MEMBER_A)).toBeInTheDocument();
    expect(
      within(pending).getByText("Giveaway · Campaign LINE-1014"),
    ).toBeInTheDocument();
    expect(within(pending).getByText("30.00 THB")).toBeInTheDocument();
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    const amount = within(form()).getByRole("textbox", { name: "Amount" });
    await user.clear(amount);
    await user.type(amount, "31");
    await waitFor(() => expect(reviewButton()).toBeEnabled());
    await user.click(reviewButton());
    await user.click(tick());
    await user.click(giveButton());
    const alert = await within(card()).findByRole("alert");
    expect(alert).toHaveTextContent(
      "An earlier reward has an unresolved outcome. Retry that exact reward before starting a different one.",
    );
    expect(alert).not.toHaveTextContent("It may have been given.");
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
  });

  it.each(REFUSALS)(
    "a %i %s refusal closes the question and keeps the server's words",
    async (status, code, words) => {
      mocks.createConversionReward.mockRejectedValueOnce(
        Object.assign(new Error(words), { status, code }),
      );
      const user = userEvent.setup();
      renderPage();
      await readyToGive(user);
      await user.click(giveButton());
      const alert = await screen.findByText(words);
      expect(alert).toHaveAttribute("role", "alert");
      expect(
        screen.queryByRole("region", { name: "Ready to give" }),
      ).toBeNull();
      expect(window.localStorage.getItem(PENDING_KEY)).toBeNull();
      expect(screen.queryByText(/^Given\./)).toBeNull();
      expect(document.activeElement).not.toBe(document.body);
    },
  );

  it("a viewer sees no give control; the page still loads, and refused reads show the server's words", async () => {
    perms.role = "viewer";
    perms.apiRole = "viewer";
    mocks.getRewardsSummary.mockRejectedValue(
      Object.assign(new Error(FORBIDDEN), { status: 403 }),
    );
    mocks.getRewardHistory.mockRejectedValue(
      Object.assign(new Error(FORBIDDEN), { status: 403 }),
    );
    renderPage();
    expect(await screen.findByText(NO_GIVE)).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Member and reward" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Review reward" })).toBeNull();
    await waitFor(() => expect(screen.getAllByText(FORBIDDEN)).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Given rewards" }),
    ).toBeInTheDocument();
  });

  it("nobody signed in: no give control, and the frames still load", async () => {
    session.status = "unauthenticated";
    renderPage();
    expect(await screen.findByText(NO_GIVE)).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Member and reward" }),
    ).toBeNull();
    expect(
      await screen.findByText("Given in October 2026"),
    ).toBeInTheDocument();
  });

  it.each(ROLES)(
    "%s: the give control shows only for a head-office Super Admin or Accountant",
    async (_who, role, apiRole, isHq, mayGive) => {
      perms.role = role;
      perms.apiRole = apiRole;
      perms.isHq = isHq;
      renderPage();
      await screen.findByText("Given in October 2026");
      expect(
        screen.queryByRole("region", { name: "Member and reward" }) !== null,
      ).toBe(mayGive);
      expect(screen.queryByText(NO_GIVE) !== null).toBe(!mayGive);
    },
  );

  it("#5710 UX 17: Given rewards shows a dash in its count badge while it loads and after it failed, never 0", async () => {
    mocks.getRewardHistory.mockImplementation(() => new Promise(() => {}));
    renderPage();
    const heading = await screen.findByRole("heading", {
      name: "Given rewards",
    });
    expect(within(heading.parentElement!).getByText("—")).toBeTruthy();
    cleanup();
    mocks.getRewardHistory.mockImplementation(async () => {
      throw { status: 503, data: { message: "Down." }, headers: {} };
    });
    renderPage();
    const failed = await screen.findByRole("heading", {
      name: "Given rewards",
    });
    await screen.findByText("Could not load given rewards");
    expect(within(failed.parentElement!).getByText("—")).toBeTruthy();
    expect(within(failed.parentElement!).queryByText(/of 0/)).toBeNull();
  });

  it("#5710 review L1: a Refresh that fails while the old page is held > the Given rewards badge drops the old count for a dash", async () => {
    mocks.getRewardHistory.mockImplementation(async () => ({
      data: [historyRow({})],
      meta: { total: 7, page: 1, limit: 20, totalPages: 1 },
    }));
    const user = userEvent.setup();
    renderPage();
    const heading = await screen.findByRole("heading", {
      name: "Given rewards",
    });
    expect(
      await within(heading.parentElement!).findByText("1 of 7"),
    ).toBeTruthy();
    mocks.getRewardHistory.mockImplementation(async () => {
      throw { status: 503, data: { message: "Down." }, headers: {} };
    });
    await user.click(
      within(heading.parentElement!).getByRole("button", { name: "Refresh" }),
    );
    expect(await within(heading.parentElement!).findByText("—")).toBeTruthy();
    expect(within(heading.parentElement!).queryByText("1 of 7")).toBeNull();
  });

  it("#5710 review L5: a type frame is loading while the old page is held > the Given rewards badge shows a dash, not the old count", async () => {
    mocks.getRewardHistory.mockImplementation(async () => ({
      data: [historyRow({})],
      meta: { total: 7, page: 1, limit: 20, totalPages: 1 },
    }));
    const user = userEvent.setup();
    renderPage();
    const heading = await screen.findByRole("heading", {
      name: "Given rewards",
    });
    expect(
      await within(heading.parentElement!).findByText("1 of 7"),
    ).toBeTruthy();
    mocks.getRewardHistory.mockImplementation(() => new Promise(() => {}));
    await user.click(await screen.findByRole("button", { name: /^Prizes/ }));
    await waitFor(() =>
      expect(mocks.getRewardHistory.mock.calls.at(-1)?.[0]).toMatchObject({
        kind: "prize",
      }),
    );
    expect(await within(heading.parentElement!).findByText("—")).toBeTruthy();
    expect(within(heading.parentElement!).queryByText("1 of 7")).toBeNull();
  });

  it("a type frame filters Given rewards to its type, and a second press shows every type", async () => {
    const user = userEvent.setup();
    renderPage();
    const search = await screen.findByRole("search", {
      name: "Search given rewards",
    });
    await user.click(await screen.findByRole("button", { name: /^Prizes/ }));
    await waitFor(() =>
      expect(mocks.getRewardHistory.mock.calls.at(-1)?.[0]).toMatchObject({
        kind: "prize",
        page: 1,
      }),
    );
    expect(screen.getByRole("button", { name: /^Prizes/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(search).getByLabelText("Type")).toHaveValue("prize");
    await user.click(screen.getByRole("button", { name: /^Prizes/ }));
    await waitFor(() =>
      expect(within(search).getByLabelText("Type")).toHaveValue(""),
    );
    expect(screen.getByRole("button", { name: /^Prizes/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("a confirmed receipt survives a remount, and the same reward is not sent again", async () => {
    mocks.createConversionReward.mockImplementation(
      async (_payload: unknown, key: string) => recordAnswer(key),
    );
    const user = userEvent.setup();
    const first = renderPage();
    await readyToGive(user);
    await user.click(giveButton());
    await screen.findByText(DONE_RECORD);
    first.unmount();
    renderPage();
    expect(
      await screen.findByText("Confirmed server receipt"),
    ).toBeInTheDocument();
    await readyToGive(user);
    await user.click(giveButton());
    expect(
      await screen.findByText(
        "This exact reward is already confirmed. It was not sent again.",
      ),
    ).toBeInTheDocument();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(1);
  });

  it.each(RETRY_KEEPS_CASES)(
    "a retry refused %s keeps the key and the card, and the next Give replays the same key",
    async (_name, refusal) => {
      mocks.createConversionReward
        .mockRejectedValueOnce(refused(NO_ANSWER, 0))
        .mockRejectedValueOnce(refusal)
        .mockImplementationOnce(async (_payload: unknown, key: string) =>
          recordAnswer(key),
        );
      const user = userEvent.setup();
      renderPage();
      await readyToGive(user);
      await user.click(giveButton());
      expect(await within(card()).findByRole("alert")).toHaveTextContent(
        "It may have been given.",
      );
      await user.click(tick());
      await user.click(giveButton());
      await waitFor(() =>
        expect(within(card()).getByRole("alert")).toHaveTextContent(
          refusal.message,
        ),
      );
      expect(within(card()).getByRole("alert")).toHaveTextContent(
        "It may have been given.",
      );
      expect(
        JSON.parse(window.localStorage.getItem(PENDING_KEY) ?? "{}"),
      ).toEqual(expect.objectContaining({ status: "pending" }));
      await user.click(tick());
      await user.click(giveButton());
      expect(await screen.findByText(DONE_RECORD)).toBeInTheDocument();
      const keys = mocks.createConversionReward.mock.calls.map(
        (call) => call[1],
      );
      expect(keys).toHaveLength(3);
      expect(new Set(keys).size).toBe(1);
    },
  );

  it("a first send to a merged member releases the key and closes the card, so another reward can be given", async () => {
    mocks.createConversionReward
      .mockRejectedValueOnce(refused(MERGED, 409, "MEMBER_ACCOUNT_MERGED"))
      .mockImplementationOnce(async (_payload: unknown, key: string) =>
        recordAnswer(key, { amount: 31 }),
      );
    const user = userEvent.setup();
    renderPage();
    await readyToGive(user);
    await user.click(giveButton());
    expect(await screen.findByText(MERGED)).toHaveAttribute("role", "alert");
    expect(screen.queryByRole("region", { name: "Ready to give" })).toBeNull();
    expect(window.localStorage.getItem(PENDING_KEY)).toBeNull();
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    const amount = within(form()).getByRole("textbox", { name: "Amount" });
    await user.clear(amount);
    await user.type(amount, "31");
    await waitFor(() => expect(reviewButton()).toBeEnabled());
    await user.click(reviewButton());
    await user.click(tick());
    await user.click(giveButton());
    expect(
      await screen.findByText(
        "Given. 1 reward (31.00 THB) is in the member's wallet now. Logged as given by admin.ad.",
      ),
    ).toBeInTheDocument();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(2);
    expect(mocks.createConversionReward.mock.calls[1][1]).not.toBe(
      mocks.createConversionReward.mock.calls[0][1],
    );
  });

  it.each(FIRST_SURE_CASES)(
    "a first send refused %s releases the key and closes the card with the server's words",
    async (_name, refusal) => {
      mocks.createConversionReward.mockRejectedValueOnce(refusal);
      const user = userEvent.setup();
      renderPage();
      await readyToGive(user);
      await user.click(giveButton());
      expect(await screen.findByText(refusal.message)).toHaveAttribute(
        "role",
        "alert",
      );
      expect(
        screen.queryByRole("region", { name: "Ready to give" }),
      ).toBeNull();
      expect(window.localStorage.getItem(PENDING_KEY)).toBeNull();
    },
  );

  it("Give sends the reviewed type, reference, amount, currency and reason, not the live form", async () => {
    mocks.createConversionReward.mockImplementation(
      async (_payload: unknown, key: string) => recordAnswer(key),
    );
    const user = userEvent.setup();
    renderPage();
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    await fillSettings(user);
    await waitFor(() => expect(reviewButton()).toBeEnabled());
    await user.click(reviewButton());
    await user.selectOptions(
      within(form()).getByRole("combobox", { name: "Type" }),
      "prize",
    );
    await user.selectOptions(
      within(form()).getByRole("combobox", { name: "Currency" }),
      "USD",
    );
    for (const [name, text] of [
      ["Amount", "31"],
      ["Reference (optional)", "Changed reference"],
      ["Reason", "Changed reason"],
    ] as const) {
      const box = within(form()).getByRole("textbox", { name });
      await user.clear(box);
      await user.type(box, text);
    }
    expect(
      within(card()).getByText("Giveaway · Campaign LINE-1014"),
    ).toBeInTheDocument();
    expect(within(card()).getAllByText("30.00 THB").length).toBeGreaterThan(0);
    await user.click(tick());
    await user.click(giveButton());
    expect(await screen.findByText(DONE_RECORD)).toBeInTheDocument();
    expect(mocks.createConversionReward.mock.calls[0][0]).toEqual({
      reward_type: REASON,
      reward_amount: 30,
      reward_currency: "THB",
      user: MEMBER_A,
      reward_kind: "giveaway",
      reason: REASON,
      reference: REFERENCE,
    });
  });

  it("Clear list does nothing while a send is open, so its outcome still shows on the card", async () => {
    let answer: (error: Error) => void = () => undefined;
    mocks.createConversionReward.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          answer = reject;
        }),
    );
    const user = userEvent.setup();
    renderPage();
    await readyToGive(user);
    await user.click(giveButton());
    await waitFor(() =>
      expect(mocks.createConversionReward).toHaveBeenCalledTimes(1),
    );
    await user.click(
      within(card()).getByRole("button", { name: "Clear list" }),
    );
    expect(card()).toBeInTheDocument();
    await act(async () => {
      answer(refused(NO_ANSWER, 0));
    });
    expect(await within(card()).findByRole("alert")).toHaveTextContent(
      "It may have been given.",
    );
  });

  it("done shows only after Given rewards has been read again", async () => {
    const held: Array<() => void> = [];
    let holdList = false;
    mocks.getRewardHistory.mockImplementation((params?: { user?: string }) =>
      holdList && !params?.user
        ? new Promise((resolve) => {
            held.push(() => resolve(EMPTY_LIST));
          })
        : Promise.resolve(EMPTY_LIST),
    );
    mocks.createConversionReward.mockImplementation(
      async (_payload: unknown, key: string) => recordAnswer(key),
    );
    const user = userEvent.setup();
    renderPage();
    await readyToGive(user);
    holdList = true;
    await user.click(giveButton());
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Ready to give" }),
      ).toBeNull(),
    );
    expect(screen.queryByText(DONE_RECORD)).toBeNull();
    await act(async () => {
      for (const release of held) release();
    });
    expect(await screen.findByText(DONE_RECORD)).toBeInTheDocument();
  });

  it("the greyed list of several members cannot be used: inert, hidden from assistive tech, and waiting on the server", async () => {
    const user = userEvent.setup();
    renderPage();
    await readyToGive(user);
    const more = within(card()).getByText(MORE_MEMBERS);
    expect(more.closest("[inert]")).not.toBeNull();
    expect(more.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(
      within(card()).getByText("Waiting on the server"),
    ).toBeInTheDocument();
  });

  it("after a reload, the pending reward shows its details, and Retry that exact reward replays the same key", async () => {
    mocks.createConversionReward
      .mockRejectedValueOnce(refused(NO_ANSWER, 0))
      .mockImplementationOnce(async (_payload: unknown, key: string) =>
        recordAnswer(key),
      );
    const user = userEvent.setup();
    const first = renderPage();
    await readyToGive(user);
    await user.click(giveButton());
    await within(card()).findByRole("alert");
    first.unmount();
    renderPage();
    const pending = await screen.findByRole("region", {
      name: "Waiting for an answer",
    });
    expect(within(pending).getByText(MEMBER_A)).toBeInTheDocument();
    expect(
      within(pending).getByText("Giveaway · Campaign LINE-1014"),
    ).toBeInTheDocument();
    expect(within(pending).getByText("30.00 THB")).toBeInTheDocument();
    expect(within(pending).getByText(REASON)).toBeInTheDocument();
    expect(pending.textContent ?? "").not.toMatch(/@/);
    await user.click(
      within(pending).getByRole("button", { name: "Retry that exact reward" }),
    );
    expect(within(card()).getAllByText(MEMBER_A).length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("region", { name: "Waiting for an answer" }),
    ).toBeNull();
    await user.click(tick());
    await user.click(giveButton());
    expect(await screen.findByText(DONE_RECORD)).toBeInTheDocument();
    expect(mocks.createConversionReward).toHaveBeenCalledTimes(2);
    expect(mocks.createConversionReward.mock.calls[1][1]).toBe(
      mocks.createConversionReward.mock.calls[0][1],
    );
  });

  // #4179: Retry rebuilds the review from the stored intent. A compensation
  // marked not for an order must post that same body again, mark included.
  it("after a marked compensation times out, Retry posts the same body and the same key", async () => {
    const markedBody = {
      reward_type: REASON,
      reward_amount: 30,
      reward_currency: "THB",
      user: MEMBER_A,
      reward_kind: "compensation",
      reason: REASON,
      reference: TICKET,
      not_for_order: true,
    };
    mocks.createConversionReward
      .mockRejectedValueOnce(refused(NO_ANSWER, 0))
      .mockImplementationOnce(
        async (
          payload: {
            reward_kind?: string;
            reason?: string;
            reference?: string;
            reward_amount?: number;
            not_for_order?: boolean;
          },
          key: string,
        ) =>
          recordAnswer(key, {
            reward_kind: payload.reward_kind,
            reason: payload.reason,
            reference: payload.reference,
            amount: payload.reward_amount,
            ...(payload.not_for_order === true ? { not_for_order: true } : {}),
          }),
      );
    const user = userEvent.setup();
    const first = renderPage();
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    await user.selectOptions(
      within(form()).getByRole("combobox", { name: "Type" }),
      "compensation",
    );
    await user.click(
      within(form()).getByRole("checkbox", { name: "Not for an order" }),
    );
    fireEvent.change(
      within(form()).getByRole("textbox", { name: "Ticket reference" }),
      { target: { value: TICKET } },
    );
    await user.type(
      within(form()).getByRole("textbox", { name: "Amount" }),
      "30",
    );
    await user.type(
      within(form()).getByRole("textbox", { name: "Reason" }),
      REASON,
    );
    await waitFor(() => expect(reviewButton()).toBeEnabled());
    await user.click(reviewButton());
    await user.click(tick());
    await user.click(giveButton());
    await within(card()).findByRole("alert");
    first.unmount();

    renderPage();
    const pending = await screen.findByRole("region", {
      name: "Waiting for an answer",
    });
    await user.click(
      within(pending).getByRole("button", { name: "Retry that exact reward" }),
    );
    await user.click(tick());
    await user.click(giveButton());
    await waitFor(() =>
      expect(mocks.createConversionReward).toHaveBeenCalledTimes(2),
    );
    expect(mocks.createConversionReward.mock.calls[1][0]).toEqual(
      mocks.createConversionReward.mock.calls[0][0],
    );
    expect(mocks.createConversionReward.mock.calls[0][0]).toEqual(markedBody);
    expect(mocks.createConversionReward.mock.calls[1][1]).toBe(
      mocks.createConversionReward.mock.calls[0][1],
    );
    expect(mocks.createConversionReward.mock.calls[1][1]).toMatch(
      /^admin-reward:/,
    );
    expect(await screen.findByText(/^Given\. 1 reward/)).toBeInTheDocument();
  });

  // #5383 (review I2): retry is read from the staged command, so an owner
  // value with surrounding spaces is still a retry and keeps its key.
  it("a retry by an owner with surrounding spaces keeps the key on an uncoded 403", async () => {
    mocks.createConversionReward
      .mockRejectedValueOnce(refused(NO_ANSWER, 0))
      .mockRejectedValueOnce(refused("Forbidden", 403));
    const user = userEvent.setup();
    const first = renderPage();
    await readyToGive(user);
    await user.click(giveButton());
    await within(card()).findByRole("alert");
    const before = JSON.parse(
      window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1") ??
        "null",
    ) as { key: string } | null;
    expect(before?.key).toBeTruthy();
    first.unmount();

    session.id = " admin-1 ";
    renderPage();
    await readyToGive(user);
    await user.click(giveButton());
    await waitFor(() =>
      expect(mocks.createConversionReward).toHaveBeenCalledTimes(2),
    );
    expect(mocks.createConversionReward.mock.calls[1][1]).toBe(before?.key);
    const after = JSON.parse(
      window.localStorage.getItem("gogocash.admin.pendingRewardGrant.v1") ??
        "null",
    ) as { key: string; status: string } | null;
    expect(after).toMatchObject({ key: before?.key, status: "pending" });
  });

  it("a Review pressed before the same-reference check answers still warns on the card when the answer lands", async () => {
    const waiting: Array<() => void> = [];
    mocks.getRewardHistory.mockImplementation((params?: { user?: string }) =>
      params?.user
        ? new Promise((resolve) => {
            waiting.push(() =>
              resolve({
                data: [
                  historyRow({ reference: REFERENCE, given_at: EARLIER_AT }),
                ],
                meta: { total: 1, page: 1, limit: 100, totalPages: 1 },
              }),
            );
          })
        : Promise.resolve(EMPTY_LIST),
    );
    const user = userEvent.setup();
    renderPage();
    await typeMember(user, MEMBER_A);
    await within(form()).findByText("Member found by member ID.");
    await fillSettings(user);
    await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    await waitFor(() => expect(reviewButton()).toBeEnabled());
    await user.click(reviewButton());
    const words = `somchai.k already got ${REFERENCE} on ${formatDateTimeLine(EARLIER_AT)}. Check before giving it again.`;
    expect(within(card()).queryByText(words)).toBeNull();
    await act(async () => {
      for (const answer of waiting) answer();
    });
    expect(await within(card()).findByText(words)).toBeInTheDocument();
    expect(tick()).toBeEnabled();
  });

  it("turning a type frame on and off brings Given rewards back to page 1", async () => {
    const rows = Array.from({ length: 20 }, (_, index) =>
      historyRow({
        source_id: `665f0c0ffee0f000000001${String(index).padStart(2, "0")}`,
      }),
    );
    mocks.getRewardHistory.mockImplementation(
      async (params?: { page?: number }) => ({
        data: rows,
        meta: { total: 45, page: params?.page ?? 1, limit: 20, totalPages: 3 },
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const pages = await screen.findByRole("navigation", {
      name: "Given rewards pages",
    });
    await user.click(within(pages).getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(mocks.getRewardHistory.mock.calls.at(-1)?.[0]).toMatchObject({
        page: 2,
      }),
    );
    await user.click(screen.getByRole("button", { name: /^Prizes/ }));
    await waitFor(() =>
      expect(mocks.getRewardHistory.mock.calls.at(-1)?.[0]).toMatchObject({
        kind: "prize",
        page: 1,
      }),
    );
    await user.click(screen.getByRole("button", { name: /^Prizes/ }));
    // The all-types page 1 may come from the query cache with no new request
    // (staleTime), so read the page the pager shows, not the last request.
    await waitFor(() => {
      const nav = screen.getByRole("navigation", {
        name: "Given rewards pages",
      });
      expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe("1");
      expect(
        within(nav).getByRole("button", { name: "Previous" }),
      ).toBeDisabled();
    });
  });
});
