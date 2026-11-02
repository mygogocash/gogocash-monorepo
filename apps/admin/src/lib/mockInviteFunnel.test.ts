import { ADMIN_V2_OUT_OF_SCOPE_MESSAGE } from "@gogocash/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import { tryMockInviteFunnelRequest } from "@/lib/mockInviteFunnel";

type FunnelBody = {
  range: string;
  steps: {
    step: string;
    reached: number;
    lost: number | null;
    lost_percent: number | null;
  }[];
  devices: unknown[];
  dead_links: unknown[];
  holding: { visitors: number; next_deletion: string | null };
};

const API_STEPS = [
  "link_opened",
  "inviter_shown",
  "consent_shown",
  "consent_declined",
  "consent_accepted",
  "signup_started",
  "signup_completed",
  "phone_verified",
  "first_activation",
  "first_conversion_approved",
];

function request(
  range = "30d",
  method = "GET",
  path = ["admin", "referral-funnel"],
) {
  return {
    method,
    path,
    searchParams: new URLSearchParams({ range }),
    body: undefined,
    role: "viewer",
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mockInviteFunnel (#4235)", () => {
  it("answers nothing unless the switch names it, so the classic sample funnel answers", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "");
    expect(tryMockInviteFunnelRequest(request())).toBeNull();
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_V2_MOCK",
      "held-conversions:empty,invite-funnel:board",
    );
    expect(tryMockInviteFunnelRequest(request())).toBeNull();
  });

  it("empty: the API's answer for a quiet period, every step at 0 in the API's order", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-funnel:empty");
    const answer = tryMockInviteFunnelRequest(request("7d"));
    expect(answer?.status).toBe(200);
    const body = answer?.body as FunnelBody;
    expect(body.range).toBe("7d");
    expect(body.steps.map((row) => row.step)).toEqual(API_STEPS);
    expect(body.steps[0]).toEqual({
      step: "link_opened",
      reached: 0,
      lost: null,
      lost_percent: null,
    });
    expect(
      body.steps
        .slice(1)
        .every(
          (row) =>
            row.reached === 0 && row.lost === 0 && row.lost_percent === null,
        ),
    ).toBe(true);
    expect(body.devices).toEqual([]);
    expect(body.dead_links).toEqual([]);
    expect(body.holding).toEqual({ visitors: 0, next_deletion: null });
  });

  it("error: 500 in the API's envelope", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-funnel:error");
    const answer = tryMockInviteFunnelRequest(request());
    expect(answer?.status).toBe(500);
    expect(answer?.body).toMatchObject({
      statusCode: 500,
      message: "Internal server error",
      path: "/admin/referral-funnel",
    });
  });

  it("refused: 403 with the API's words for an admin whose markets leave out Thailand", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-funnel:refused");
    const answer = tryMockInviteFunnelRequest(request());
    expect(answer?.status).toBe(403);
    expect(answer?.body).toMatchObject({
      statusCode: 403,
      message: ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
    });
  });

  it('"*" applies its state, an exact key wins over it, and no other route or method is answered', () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    expect(tryMockInviteFunnelRequest(request())?.status).toBe(500);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error,invite-funnel:refused");
    expect(tryMockInviteFunnelRequest(request())?.status).toBe(403);
    expect(tryMockInviteFunnelRequest(request("30d", "POST"))).toBeNull();
    expect(
      tryMockInviteFunnelRequest(
        request("30d", "GET", ["admin", "referral-insights"]),
      ),
    ).toBeNull();
  });

  it("is wired into handleMockApiRequest ahead of the classic sample funnel", async () => {
    const opened = async () =>
      ((await handleMockApiRequest(request())).body as FunnelBody).steps[0]
        .reached;
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "");
    expect(await opened()).toBe(1284);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-funnel:empty");
    expect(await opened()).toBe(0);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-funnel:refused");
    expect((await handleMockApiRequest(request())).status).toBe(403);
  });
});
