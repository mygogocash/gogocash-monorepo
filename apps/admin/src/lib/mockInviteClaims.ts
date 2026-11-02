/**
 * Admin mock for Invite claims, redesign page 47 (#4236). Fixture-only; the
 * real API never reaches this module.
 *
 * Switch only. GET /admin/referral-claims and POST
 * /admin/referral-claims/:id/decide answer from here only when
 * NEXT_PUBLIC_ADMIN_V2_MOCK names `invite-claims`; otherwise this returns null
 * and mockAdminFeatures answers the classic page as it does today.
 *
 * NEXT_PUBLIC_ADMIN_V2_MOCK is a comma list of <key>:<state>, read on every
 * request. States for `invite-claims`:
 *   board    the boards' claims: three waiting (one with no account found),
 *            two approved and one rejected, oldest filed first; deciding
 *            answers as settleReferralClaim does, and approving the oldest
 *            waiting claim is refused because its friend gained an inviter
 *            while it waited (1D)
 *   empty    no claim in any tab (1E)
 *   error    500 in the API's envelope (1G)
 *   refused  403 in the API's envelope, with RolesGuard's words
 * "*" applies empty, error and refused; an exact key wins over "*". Unknown
 * states are ignored. Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="invite-claims:board" npm run dev
 *
 * mockApiCore checks the write permission before any hook, so a decision that
 * reaches this module came from a role the mock lets write.
 */
// The boards' data lives here and this module depends on nothing: mockApiCore
// loads it, and every lib/api module loads the axios client, which loads
// mockApiCore (no-circular-deps.test.ts).

/** A claim row as GET /admin/referral-claims sends it (referrals.service.ts). */
export type InviteClaimWire = {
  id: string;
  claimant_id: string;
  claimant_name: string;
  inviter_id: string;
  inviter_name: string;
  referral_code: string;
  status: "pending" | "unmatched" | "approved" | "rejected";
  filed_at: string;
  decided_at: string | null;
  decided_by: string | null;
  decided_reason: string | null;
  evidence: string;
  masked: string;
  named_by: string;
};

export type InviteClaimsBoard = {
  pending: InviteClaimWire[];
  approved: InviteClaimWire[];
  rejected: InviteClaimWire[];
};

/** The oldest waiting claim: approving it answers `already_referred` (1D). */
export const INVITE_CLAIMS_REFUSED_ID = "66f1c2a9e4b07d3a1c5e9a01";

/** The waiting claim no account matched when it was sent (`unmatched`). */
export const INVITE_CLAIMS_UNMATCHED_ID = "66f1c2a9e4b07d3a1c5e9a02";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * The boards' claims, dated back from `nowMs` so the ages read as drawn: the
 * two older waiting claims are past 3 days (amber), the newest is not.
 */
export function inviteClaimsBoard(nowMs: number): InviteClaimsBoard {
  const ago = (ms: number) => new Date(nowMs - ms).toISOString();
  return {
    pending: [
      {
        id: INVITE_CLAIMS_REFUSED_ID,
        claimant_id: "66f1c2a9e4b07d3a1c5e8f21",
        claimant_name: "mali.t",
        inviter_id: "66f1c2a9e4b07d3a1c5e8f20",
        inviter_name: "somchai.j",
        referral_code: "",
        status: "pending",
        filed_at: ago(5 * DAY_MS + 2 * HOUR_MS),
        decided_at: null,
        decided_by: null,
        decided_reason: null,
        evidence: "route",
        masked: "•••8f21",
        named_by: "user_id",
      },
      {
        id: INVITE_CLAIMS_UNMATCHED_ID,
        claimant_id: "",
        claimant_name: "",
        inviter_id: "66f1c2a9e4b07d3a1c5e8f22",
        inviter_name: "wanida.c",
        referral_code: "",
        status: "unmatched",
        filed_at: ago(4 * DAY_MS),
        decided_at: null,
        decided_by: null,
        decided_reason: null,
        evidence: "inviter_reported",
        masked: "noknok•••",
        named_by: "email",
      },
      {
        id: "66f1c2a9e4b07d3a1c5e9a03",
        claimant_id: "66f1c2a9e4b07d3a1c5e8f24",
        claimant_name: "ploy.s",
        inviter_id: "66f1c2a9e4b07d3a1c5e8f23",
        inviter_name: "niran.k",
        referral_code: "",
        status: "pending",
        filed_at: ago(DAY_MS + 3 * HOUR_MS),
        decided_at: null,
        decided_by: null,
        decided_reason: null,
        evidence: "inviter_reported",
        masked: "081•••5678",
        named_by: "phone",
      },
    ],
    approved: [
      {
        id: "66f1c2a9e4b07d3a1c5e9a11",
        claimant_id: "66f1c2a9e4b07d3a1c5e8f26",
        claimant_name: "kanya.p",
        inviter_id: "66f1c2a9e4b07d3a1c5e8f25",
        inviter_name: "arthit.s",
        referral_code: "",
        status: "approved",
        filed_at: ago(21 * DAY_MS),
        decided_at: ago(19 * DAY_MS),
        decided_by: "66f1c2a9e4b07d3a1c5e7b01",
        decided_reason: "The friend sent a screenshot of the invite.",
        evidence: "route",
        masked: "•••8f26",
        named_by: "user_id",
      },
      {
        id: "66f1c2a9e4b07d3a1c5e9a12",
        claimant_id: "66f1c2a9e4b07d3a1c5e8f28",
        claimant_name: "",
        inviter_id: "66f1c2a9e4b07d3a1c5e8f27",
        inviter_name: "pim.r",
        referral_code: "",
        status: "approved",
        filed_at: ago(12 * DAY_MS),
        decided_at: ago(12 * DAY_MS),
        decided_by: "auto",
        decided_reason: null,
        evidence: "friend_named",
        masked: "",
        named_by: "",
      },
    ],
    rejected: [
      {
        id: "66f1c2a9e4b07d3a1c5e9a21",
        claimant_id: "66f1c2a9e4b07d3a1c5e8f2a",
        claimant_name: "tawan.b",
        inviter_id: "66f1c2a9e4b07d3a1c5e8f29",
        inviter_name: "chai.w",
        referral_code: "K7M2QX",
        status: "rejected",
        filed_at: ago(30 * DAY_MS),
        decided_at: ago(28 * DAY_MS),
        decided_by: "66f1c2a9e4b07d3a1c5e7b01",
        decided_reason: "No sign of an invitation.",
        evidence: "",
        masked: "",
        named_by: "",
      },
    ],
  };
}

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

type InviteClaimsState = "board" | "empty" | "error" | "refused";

const KEY = "invite-claims";
const LIST = "admin/referral-claims";
const DECIDE = /^admin\/referral-claims\/([^/]+)\/decide$/;
/** RolesGuard's words (apps/api/src/admin/roles.guard.ts). */
const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
const MEMBER_ID = /^[0-9a-f]{24}$/i;

function stateFor(): InviteClaimsState | null {
  const states = new Map<string, string>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (name) states.set(name, state);
  }
  const exact = states.get(KEY);
  if (
    exact === "board" ||
    exact === "empty" ||
    exact === "error" ||
    exact === "refused"
  ) {
    return exact;
  }
  const any = states.get("*");
  if (any === "empty" || any === "error" || any === "refused") return any;
  return null;
}

/** The API's error envelope (SanitisedExceptionFilter): four keys, one message. */
function envelope(statusCode: number, message: string) {
  return {
    statusCode,
    message,
    timestamp: new Date().toISOString(),
    path: `/${LIST}`,
  };
}

/** One tab, oldest filed first, cut to the page as the service does. */
function listBody(board: InviteClaimsBoard, searchParams: URLSearchParams) {
  const status = searchParams.get("status");
  const rows =
    status === "approved"
      ? board.approved
      : status === "rejected"
        ? board.rejected
        : status === "unmatched"
          ? board.pending.filter((row) => row.status === "unmatched")
          : status === "not_found"
            ? []
            : board.pending;
  const limit = Math.min(
    Math.max(Number(searchParams.get("limit")) || 20, 1),
    100,
  );
  const page = Math.max(Number(searchParams.get("page")) || 1, 1);
  return {
    items: rows.slice((page - 1) * limit, page * limit),
    total: rows.length,
  };
}

/** settleReferralClaim's answers, on the board's claims. */
function decideBody(board: InviteClaimsBoard, claimId: string, body: unknown) {
  const waiting = board.pending.find((row) => row.id === claimId);
  if (!waiting) {
    const settled = [...board.approved, ...board.rejected].some(
      (row) => row.id === claimId,
    );
    return { settled: false, status: settled ? "not_pending" : "not_found" };
  }
  const sent = (body !== null && typeof body === "object" ? body : {}) as {
    approve?: unknown;
    friend_id?: unknown;
  };
  // The controller reads `approve === true`, so anything else rejects.
  if (sent.approve !== true) return { settled: true, status: "rejected" };
  if (waiting.id === INVITE_CLAIMS_REFUSED_ID) {
    return { settled: false, status: "already_referred" };
  }
  if (waiting.status === "unmatched") {
    const friendId =
      typeof sent.friend_id === "string" ? sent.friend_id.trim() : "";
    if (!MEMBER_ID.test(friendId)) {
      return { settled: false, status: "no_account" };
    }
    if (friendId.toLowerCase() === waiting.inviter_id.toLowerCase()) {
      return { settled: false, status: "self_referral" };
    }
  }
  return { settled: true, status: "approved" };
}

/** Answers the claim list and the decision in the drawn states; null for every other request. */
export function tryMockInviteClaimsRequest(
  input: MockApiInput,
): MockApiResult | null {
  const method = input.method.toUpperCase();
  const joined = input.path.join("/");
  const decision = method === "POST" ? DECIDE.exec(joined) : null;
  if (!decision && !(method === "GET" && joined === LIST)) return null;
  const state = stateFor();
  if (state === null) return null;
  if (decision) {
    if (state !== "board") return null;
    return {
      status: 200,
      body: decideBody(inviteClaimsBoard(Date.now()), decision[1], input.body),
    };
  }
  if (state === "error") {
    return { status: 500, body: envelope(500, "Internal server error") };
  }
  if (state === "refused") {
    return { status: 403, body: envelope(403, FORBIDDEN_MESSAGE) };
  }
  if (state === "empty") {
    return { status: 200, body: { items: [], total: 0 } };
  }
  return {
    status: 200,
    body: listBody(inviteClaimsBoard(Date.now()), input.searchParams),
  };
}
