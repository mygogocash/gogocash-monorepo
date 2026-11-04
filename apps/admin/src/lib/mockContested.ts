/**
 * Admin mock for MyCashback contested, redesign page 14 (#4197).
 * Fixture-only; `/api/backend` (the real API) never reaches this module.
 *
 * It answers the two writes page 14 makes that no mock answered before, and
 * only when NEXT_PUBLIC_ADMIN_V2_MOCK names `contested-link`; otherwise it
 * returns null and the core answers as before (404 for the super admin):
 *   POST /admin/money-operations/mycashback/preview     (with or without user_id)
 *   POST /admin/money-operations/mycashback/adjudicate  (Link)
 * The list, GET /admin/money-operations/mycashback/stranded, stays with
 * mockAdminV2MoneyHome.ts (#4689), which owns it and its search; the five
 * accounts below are its accounts, with the same ids, masks and balances.
 *
 * Both mirror the API (admin-money-operations.service.ts): the DTO's checks
 * and words first (unknown fields, the ids, the trimmed reason of 10 to 500
 * characters, confirm, the token and key shapes), then the verdict that
 * mycashback-adjudication.ts gives for the member, word for word. A refusal
 * is an answer (200), not an error. No state is kept: a Link does not change
 * the list, and any well-formed token is accepted. mockApiCore checks the
 * write permission first, so only the super admin mock user
 * (admin@gogocash.co) reaches preview and Link; the real API also lets a
 * head-office Admin through.
 *
 * NEXT_PUBLIC_ADMIN_V2_MOCK is a comma list of <key>:<state>, read on every
 * request:
 *   contested-link  board    the answers below
 *                   off      as board, but linking is switched off: the
 *                            preview says apply_enabled false and Link
 *                            answers 403 with the API's switch words
 *                   stale    as board, but Link answers 409 with the API's
 *                            stale-preview words
 *                   error    500 on preview and Link
 *                   refused  403 with the API's RolesGuard words on both
 * "*" applies error and refused; an exact key wins over "*". Unknown states
 * are ignored. The shared mock reports the linking switch off, so to see
 * Link on, make that read unknown as well:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="contested-link:board,feature-status:error" npm run dev
 */
// The fixture values live here, not in the page's test data, so this module
// loads nothing at all: mockApiCore loads it, and every lib/api module loads
// the axios client, which loads mockApiCore (no-circular-deps.test.ts).
// redesign/contested/contestedFixtures.ts types every value against
// moneyOperationsApi at compile time.

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

type LinkMockState = "board" | "off" | "stale" | "error" | "refused";

/** A MyCashback account as the preview sends it: contact masked, THB as exact text. */
type Account = {
  account_id: string;
  buyer_id: string | null;
  phone: string;
  email: string;
  balance_thb: string;
  owner_user_id: string | null;
};

/** A member who could own an account, as the preview lists them. */
type Claimant = {
  user_id: string;
  exists: boolean;
  mobile: string;
  email: string;
  joined_at: string | null;
  disabled: boolean;
  matches_account_contact: boolean;
  holds_this_account: boolean;
  holds_other_links: boolean;
  settled_withdrawals: number;
  settled_amount_by_currency: Record<string, string>;
};

/** The verdict mycashback-adjudication.ts gives for linking one member. */
type Verdict =
  | { ok: true; warnings: string[] }
  | { ok: false; refusal: string; message: string };

type Claim = { claimant: Claimant; verdict: Verdict };

const LINK_KEY = "contested-link";
const PREVIEW_ROUTE = "admin/money-operations/mycashback/preview";
const LINK_ROUTE = "admin/money-operations/mycashback/adjudicate";
/** The DTO's shapes (dto/money-operation.dto.ts). */
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const PREVIEW_TTL_MS = 15 * 60 * 1000;
const PREVIEW_FIELDS = ["account_id", "user_id"];
const LINK_FIELDS = [
  "reason",
  "confirm",
  "preview_token",
  "idempotency_key",
  "account_id",
  "user_id",
];

/** The API's words (admin-money-operations.service.ts, roles.guard.ts). */
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";
const SWITCHED_OFF =
  "Recording MyCashback ownership decisions is switched off on this server (MYCASHBACK_ADJUDICATION_ENABLED).";
const PREVIEW_STALE =
  "This record changed after you previewed it. Nothing was written. Preview it again.";
const NO_ACCOUNT = "That MyCashback account does not exist.";
const NO_USER = "That user does not exist.";

const A01 = "665f0c0ffee0000000000a01";
const A02 = "665f0c0ffee0000000000a02";
const A03 = "665f0c0ffee0000000000a03";
const A04 = "665f0c0ffee0000000000a04";
const A05 = "665f0c0ffee0000000000a05";
const B1 = "665f0c0ffee00000000000b1";
const B2 = "665f0c0ffee00000000000b2";
const B3 = "665f0c0ffee00000000000b3";
const B4 = "665f0c0ffee00000000000b4";
const B5 = "665f0c0ffee00000000000b5";
const B6 = "665f0c0ffee00000000000b6";

/** The test data's ids: mockAdminV2MoneyHome's five accounts and six members. */
export const CONTESTED_IDS = {
  A01,
  A02,
  A03,
  A04,
  A05,
  B1,
  B2,
  B3,
  B4,
  B5,
  B6,
} as const;

/** mockAdminV2MoneyHome's five stranded accounts, as the preview sends them, by account ID. */
export const CONTESTED_ACCOUNTS: readonly Account[] = [
  {
    account_id: A01,
    buyer_id: "4410023187",
    phone: "***5678",
    email: "s***@example.com",
    balance_thb: "1250.5",
    owner_user_id: null,
  },
  {
    account_id: A02,
    buyer_id: "4410023902",
    phone: "***2222",
    email: "N***@Example.com",
    balance_thb: "89.99",
    owner_user_id: null,
  },
  {
    account_id: A03,
    buyer_id: null,
    phone: "(none)",
    email: "(none)",
    balance_thb: "3.125",
    owner_user_id: null,
  },
  {
    account_id: A04,
    buyer_id: "4410024410",
    phone: "***0000",
    email: "p***@example.co.th",
    balance_thb: "0.375",
    owner_user_id: null,
  },
  {
    account_id: A05,
    buyer_id: "4410025512",
    phone: "***6789",
    email: "k***@example.com",
    balance_thb: "512",
    owner_user_id: null,
  },
];

/** A member who matches the account's phone or email and holds no link; each claim overrides some fields. */
const MEMBER: Omit<Claimant, "user_id"> = {
  exists: true,
  mobile: "***5678",
  email: "s***@example.com",
  joined_at: "2025-03-14T02:30:00.000Z",
  disabled: false,
  matches_account_contact: true,
  holds_this_account: false,
  holds_other_links: false,
  settled_withdrawals: 0,
  settled_amount_by_currency: {},
};

/** mycashback-adjudication.ts's warning when other members also match. */
function contested(others: string): string {
  return `CONTESTED: 1 other user(s) also match this account (${others}). Linking it here means deciding they do NOT own it. Record what verified the choice.`;
}

/**
 * Who claims each account, with the verdict for linking that member, word
 * for word. A01 is the reported shape: two members, one recycled phone, no
 * paid withdrawal. A02 has paid withdrawals that name another member (board
 * 1D). A03 has no phone or email, so nobody matches. A04's only member
 * already holds a link. A05 is uncontested.
 */
export const CONTESTED_CLAIMS: Readonly<Record<string, readonly Claim[]>> = {
  [A01]: [
    {
      claimant: { ...MEMBER, user_id: B1 },
      verdict: { ok: true, warnings: [contested(B2)] },
    },
    {
      claimant: {
        ...MEMBER,
        user_id: B2,
        joined_at: "2026-06-02T11:05:00.000Z",
      },
      verdict: { ok: true, warnings: [contested(B1)] },
    },
  ],
  [A02]: [
    {
      claimant: {
        ...MEMBER,
        user_id: B3,
        mobile: "***2222",
        email: "N***@Example.com",
        joined_at: "2024-11-20T08:00:00.000Z",
      },
      verdict: {
        ok: false,
        refusal: "settled_history_names_another_user",
        message: `Settled withdrawals against account ${A02} name ${B4}, not ${B3}. That is on-disk proof of who already drew this balance; it cannot be overridden here.`,
      },
    },
    {
      claimant: {
        ...MEMBER,
        user_id: B4,
        mobile: "***9999",
        email: "d***@example.com",
        joined_at: "2023-07-01T01:00:00.000Z",
        matches_account_contact: false,
        settled_withdrawals: 2,
        settled_amount_by_currency: { THB: "120.505" },
      },
      verdict: {
        ok: true,
        warnings: [
          contested(B3),
          `SUPPORTED: settled withdrawal history already names ${B4} against this account.`,
        ],
      },
    },
  ],
  [A03]: [],
  [A04]: [
    {
      claimant: {
        ...MEMBER,
        user_id: B5,
        mobile: "***0000",
        email: "p***@example.co.th",
        holds_other_links: true,
      },
      verdict: {
        ok: false,
        refusal: "user_already_linked",
        message: `User ${B5} already holds a MyCashback link. Adjudication assigns an account to an UNLINKED user; releasing and re-linking is a separate, deliberate operation.`,
      },
    },
  ],
  [A05]: [
    {
      claimant: {
        ...MEMBER,
        user_id: B6,
        mobile: "***6789",
        email: "k***@example.com",
      },
      verdict: { ok: true, warnings: [] },
    },
  ],
};

function mockLinkState(): LinkMockState | null {
  const states = new Map<string, string>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (name) states.set(name, state);
  }
  const exact = states.get(LINK_KEY);
  if (
    exact === "board" ||
    exact === "off" ||
    exact === "stale" ||
    exact === "error" ||
    exact === "refused"
  ) {
    return exact;
  }
  const any = states.get("*");
  if (any === "error" || any === "refused") return any;
  return null;
}

/** The API's error envelope (SanitisedExceptionFilter): four keys, one message. */
function envelope(
  route: string,
  statusCode: number,
  message: string,
): MockApiResult {
  return {
    status: statusCode,
    body: {
      statusCode,
      message,
      timestamp: new Date().toISOString(),
      path: `/${route}`,
    },
  };
}

/** The global pipe's whitelist (forbidNonWhitelisted): an unknown field is a 400. */
function unknownField(
  body: Record<string, unknown>,
  allowed: readonly string[],
): string | null {
  return Object.keys(body).find((key) => !allowed.includes(key)) ?? null;
}

/** The DTO's `@Matches(OBJECT_ID)` on one id field. */
function badId(
  route: string,
  body: Record<string, unknown>,
  field: "account_id" | "user_id",
): MockApiResult | null {
  const value = body[field];
  if (typeof value === "string" && OBJECT_ID.test(value)) return null;
  return envelope(
    route,
    400,
    `${field} must match /^[a-f0-9]{24}$/i regular expression`,
  );
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function claimsOf(accountId: string): readonly Claim[] {
  return CONTESTED_CLAIMS[accountId] ?? [];
}

function previewAnswer(
  body: Record<string, unknown>,
  state: LinkMockState,
  now: number,
): MockApiResult {
  const extra = unknownField(body, PREVIEW_FIELDS);
  if (extra) {
    return envelope(PREVIEW_ROUTE, 400, `property ${extra} should not exist`);
  }
  const accountProblem = badId(PREVIEW_ROUTE, body, "account_id");
  if (accountProblem) return accountProblem;
  if (body.user_id !== undefined) {
    const userProblem = badId(PREVIEW_ROUTE, body, "user_id");
    if (userProblem) return userProblem;
  }
  const accountId = String(body.account_id).toLowerCase();
  const account = CONTESTED_ACCOUNTS.find(
    (row) => row.account_id === accountId,
  );
  if (!account) return envelope(PREVIEW_ROUTE, 404, NO_ACCOUNT);
  const summary = {
    account: { ...account },
    claimants: claimsOf(accountId).map((claim) => ({ ...claim.claimant })),
    apply_enabled: state !== "off",
  };
  if (body.user_id === undefined) return { status: 200, body: { summary } };
  const userId = String(body.user_id).toLowerCase();
  const claim = claimsOf(accountId).find(
    (row) => row.claimant.user_id === userId,
  );
  if (!claim) return envelope(PREVIEW_ROUTE, 404, NO_USER);
  const answered = {
    ...summary,
    subject_user_id: userId,
    verdict: claim.verdict,
  };
  // A refusal is an answer, not a preview to confirm: no token.
  if (!claim.verdict.ok) return { status: 200, body: { summary: answered } };
  return {
    status: 200,
    body: {
      preview_token: `mock-contest-${accountId.slice(-3)}-${userId.slice(-2)}-${now.toString(36)}`,
      expires_at: new Date(now + PREVIEW_TTL_MS).toISOString(),
      summary: answered,
    },
  };
}

function linkAnswer(
  body: Record<string, unknown>,
  state: LinkMockState,
): MockApiResult {
  const extra = unknownField(body, LINK_FIELDS);
  if (extra) {
    return envelope(LINK_ROUTE, 400, `property ${extra} should not exist`);
  }
  const reason = text(body.reason);
  if (reason.length < 10) {
    return envelope(
      LINK_ROUTE,
      400,
      "reason must be longer than or equal to 10 characters",
    );
  }
  if (reason.length > 500) {
    return envelope(
      LINK_ROUTE,
      400,
      "reason must be shorter than or equal to 500 characters",
    );
  }
  if (body.confirm !== true) {
    return envelope(LINK_ROUTE, 400, "confirm must be equal to true");
  }
  const token =
    typeof body.preview_token === "string" ? body.preview_token : "";
  if (!TOKEN.test(token)) {
    return envelope(
      LINK_ROUTE,
      400,
      "preview_token must match /^[A-Za-z0-9_-]{16,128}$/ regular expression",
    );
  }
  const key =
    typeof body.idempotency_key === "string" ? body.idempotency_key : "";
  if (!TOKEN.test(key)) {
    return envelope(
      LINK_ROUTE,
      400,
      "idempotency_key must match /^[A-Za-z0-9_-]{16,128}$/ regular expression",
    );
  }
  const accountProblem = badId(LINK_ROUTE, body, "account_id");
  if (accountProblem) return accountProblem;
  const userProblem = badId(LINK_ROUTE, body, "user_id");
  if (userProblem) return userProblem;
  if (state === "off") return envelope(LINK_ROUTE, 403, SWITCHED_OFF);
  const accountId = String(body.account_id).toLowerCase();
  const userId = String(body.user_id).toLowerCase();
  if (!CONTESTED_ACCOUNTS.some((row) => row.account_id === accountId)) {
    return envelope(LINK_ROUTE, 404, NO_ACCOUNT);
  }
  const claim = claimsOf(accountId).find(
    (row) => row.claimant.user_id === userId,
  );
  if (!claim) return envelope(LINK_ROUTE, 404, NO_USER);
  if (state === "stale") return envelope(LINK_ROUTE, 409, PREVIEW_STALE);
  const answer = { idempotency_key: key, replayed: false };
  if (!claim.verdict.ok) {
    return {
      status: 200,
      body: {
        linked: false,
        refusal: claim.verdict.refusal,
        message: claim.verdict.message,
        operation_status: "refused",
        ...answer,
      },
    };
  }
  return {
    status: 200,
    body: {
      linked: true,
      user_id: userId,
      account_id: accountId,
      warnings: claim.verdict.warnings,
      operation_status: "completed",
      ...answer,
    },
  };
}

/** Answers the preview and Link while the switch names `contested-link`; null for every other request. */
export function tryMockContestedRequest(
  input: MockApiInput,
): MockApiResult | null {
  const method = input.method.toUpperCase();
  const route = input.path.join("/");
  if (method !== "POST" || (route !== PREVIEW_ROUTE && route !== LINK_ROUTE)) {
    return null;
  }
  const state = mockLinkState();
  if (state === null) return null;
  if (state === "refused") return envelope(route, 403, FORBIDDEN);
  if (state === "error") return envelope(route, 500, "Internal server error");
  const body =
    input.body && typeof input.body === "object"
      ? (input.body as Record<string, unknown>)
      : {};
  return route === PREVIEW_ROUTE
    ? previewAnswer(body, state, Date.now())
    : linkAnswer(body, state);
}
