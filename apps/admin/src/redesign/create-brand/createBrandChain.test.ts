import {
  ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE,
  type AdminV2BrandJoinRequest,
} from "@gogocash/contracts";
import { describe, expect, it, vi } from "vitest";

import type { Offer } from "@/types/api";

import {
  runCreateChain,
  type ChainDeps,
  type ChainPlan,
  type ChainProgress,
} from "./createBrandChain";

function deps(calls: string[]): ChainDeps {
  return {
    createBrand: vi.fn(async () => {
      calls.push("POST /brand");
      return { _id: "b-new", brand_name: "Shopee", brand_slug: "shopee" };
    }),
    saveCountries: vi.fn(async (id: string) => {
      calls.push(`PUT /brand/${id}/countries`);
      return {};
    }),
    join: vi.fn(async (body: AdminV2BrandJoinRequest) => {
      calls.push(`POST /admin/brand-join ${body.request_id}`);
      return {
        replayed: false,
        join: {
          undo_id: "u1",
          request_id: body.request_id,
          partner: body.partner,
          campaign_id: body.campaign_id,
          program_id: "p1",
          brand_id: body.picks[0].brand_id,
          brand_name: "Shopee",
          countries: body.picks.map((p) => p.country),
          status: "joined" as const,
          joined_at: "2026-11-05T00:00:00.000Z",
          undone_at: null,
        },
      };
    }),
    attach: vi.fn(async (brandId: string) => {
      calls.push(`POST /brand/${brandId}/integrations`);
      return { _id: "p-impact" } as Offer;
    }),
    readProgram: vi.fn(async (id: string) => {
      calls.push(`GET /offer/admin/${id}`);
      return { _id: id, status: "pending_review" } as unknown as Offer;
    }),
    patchProgram: vi.fn(async (id: string) => {
      calls.push(`PATCH /admin/update-offer/${id}`);
    }),
  };
}

/** Said after the join's coded 403 when the plan has program settings. */
const PROGRAM_NOT_SAVED =
  "The program settings on this page were not saved: an admin whose markets hold every country of the link must set them.";

const CREATE_JOIN: ChainPlan = {
  create: { form: new FormData(), countries: ["MY"] },
  link: {
    kind: "join",
    partner: "involve",
    campaignId: "7208",
    countries: ["TH", "SG", "MY"],
  },
  program: () => new FormData(),
};

describe("runCreateChain: the 4E write order", () => {
  it("POST /brand, PUT countries, the join, then PATCH the program", async () => {
    const calls: string[] = [];
    const d = deps(calls);
    const result = await runCreateChain(CREATE_JOIN, {}, d, () => {});
    expect(result.ok).toBe(true);
    expect(calls.map((c) => c.replace(/ [\w-]+$/, ""))).toEqual([
      "POST /brand",
      "PUT /brand/b-new/countries",
      "POST /admin/brand-join",
      "GET /offer/admin/p1",
      "PATCH /admin/update-offer/p1",
    ]);
    expect(d.saveCountries).toHaveBeenCalledWith("b-new", ["MY"]);
    expect(d.join).toHaveBeenCalledWith(
      expect.objectContaining({
        partner: "involve",
        campaign_id: "7208",
        picks: [
          { country: "TH", brand_id: "b-new" },
          { country: "SG", brand_id: "b-new" },
          { country: "MY", brand_id: "b-new" },
        ],
      }),
    );
  });

  it("a failed later step names the step and shows the server's words", async () => {
    const calls: string[] = [];
    const d = deps(calls);
    d.saveCountries = vi.fn(async () => {
      throw { message: "The brand countries changed since you opened them." };
    });
    const result = await runCreateChain(CREATE_JOIN, {}, d, () => {});
    expect(result).toMatchObject({
      ok: false,
      step: "countries",
      message:
        "Saving the brand's countries did not finish: The brand countries changed since you opened them.",
    });
  });

  // #4336, the sibling of the merge's replay 403 (#5694 review): a retry of
  // a join that went through, now outside the admin's markets, is refused
  // with its own code. The link was added, so the chain never says it "did
  // not finish".
  it.each([
    [
      "as the admin client rejects it",
      {
        status: 403,
        data: {
          statusCode: 403,
          code: "BRAND_JOIN_REPLAY_OUT_OF_SCOPE",
          message: ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE,
        },
      },
    ],
    [
      "as a raw axios error",
      {
        message: "Request failed with status code 403",
        response: {
          status: 403,
          data: {
            statusCode: 403,
            code: "BRAND_JOIN_REPLAY_OUT_OF_SCOPE",
            message: ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE,
          },
        },
      },
    ],
  ])(
    "a join that went through earlier, its result withheld (the coded 403, %s) > the server's words alone, marked joinedEarlier, and nothing after the join runs",
    async (_shape, withheld) => {
      const calls: string[] = [];
      const d = deps(calls);
      d.join = vi.fn(async () => {
        throw withheld;
      });
      const result = await runCreateChain(CREATE_JOIN, {}, d, () => {});
      expect(result).toEqual({
        ok: false,
        step: "link",
        // The program step never ran, and the page must say so (review
        // round 1 auth L2 on #5717).
        message: `${ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE} ${PROGRAM_NOT_SAVED}`,
        joinedEarlier: true,
        progress: expect.objectContaining({
          brandId: "b-new",
          countriesSaved: true,
          requestId: expect.any(String),
        }),
      });
      expect(d.readProgram).not.toHaveBeenCalled();
      expect(d.patchProgram).not.toHaveBeenCalled();
    },
  );

  it("the coded 403 on a plan with no program settings > the server's words alone", async () => {
    const d = deps([]);
    d.join = vi.fn(async () => {
      throw {
        status: 403,
        data: {
          statusCode: 403,
          code: "BRAND_JOIN_REPLAY_OUT_OF_SCOPE",
          message: ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE,
        },
      };
    });
    const noProgram: ChainPlan = {
      create: CREATE_JOIN.create,
      link: CREATE_JOIN.link,
    };
    const result = await runCreateChain(noProgram, {}, d, () => {});
    expect(result).toMatchObject({
      ok: false,
      step: "link",
      message: ADMIN_V2_BRAND_JOIN_REPLAY_OUT_OF_SCOPE_MESSAGE,
      joinedEarlier: true,
    });
  });

  it.each([
    ["a 403 with no code", { status: 403, data: { message: "No access." } }],
    [
      "the code on another status",
      {
        status: 409,
        data: { code: "BRAND_JOIN_REPLAY_OUT_OF_SCOPE", message: "No access." },
      },
    ],
  ])(
    "%s on the join > still 'did not finish', not marked joinedEarlier",
    async (_label, refused) => {
      const d = deps([]);
      d.join = vi.fn(async () => {
        throw refused;
      });
      const result = await runCreateChain(CREATE_JOIN, {}, d, () => {});
      expect(result).toMatchObject({
        ok: false,
        step: "link",
        message: "Adding the link did not finish: No access.",
      });
      expect(result).not.toHaveProperty("joinedEarlier");
    },
  );

  it("the coded 403 on a step other than the join > that step did not finish", async () => {
    const d = deps([]);
    d.saveCountries = vi.fn(async () => {
      throw {
        status: 403,
        data: {
          code: "BRAND_JOIN_REPLAY_OUT_OF_SCOPE",
          message: "No access.",
        },
      };
    });
    const result = await runCreateChain(CREATE_JOIN, {}, d, () => {});
    expect(result).toMatchObject({
      ok: false,
      step: "countries",
      message: "Saving the brand's countries did not finish: No access.",
    });
    expect(result).not.toHaveProperty("joinedEarlier");
  });

  it("a retry never creates the brand twice, and sends the same request id", async () => {
    const calls: string[] = [];
    const d = deps(calls);
    let kept: ChainProgress = {};
    let joins = 0;
    d.join = vi.fn(async (body) => {
      joins += 1;
      calls.push(`POST /admin/brand-join ${body.request_id}`);
      if (joins === 1) throw { message: "Network Error" };
      return {
        replayed: false,
        join: {
          undo_id: "u1",
          request_id: body.request_id,
          partner: body.partner,
          campaign_id: body.campaign_id,
          program_id: "p1",
          brand_id: "b-new",
          brand_name: "Shopee",
          countries: ["TH"],
          status: "joined" as const,
          joined_at: "2026-11-05T00:00:00.000Z",
          undone_at: null,
        },
      };
    });
    const first = await runCreateChain(CREATE_JOIN, kept, d, (next) => {
      kept = next;
    });
    expect(first).toMatchObject({ ok: false, step: "link" });
    const second = await runCreateChain(CREATE_JOIN, kept, d, (next) => {
      kept = next;
    });
    expect(second.ok).toBe(true);
    expect(d.createBrand).toHaveBeenCalledTimes(1);
    expect(d.saveCountries).toHaveBeenCalledTimes(1);
    const ids = (d.join as ReturnType<typeof vi.fn>).mock.calls.map(
      ([body]) => (body as { request_id: string }).request_id,
    );
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it("a failed PATCH is retried alone", async () => {
    const calls: string[] = [];
    const d = deps(calls);
    let kept: ChainProgress = {};
    let patches = 0;
    d.patchProgram = vi.fn(async () => {
      patches += 1;
      if (patches === 1) throw { message: "Max cap is too high." };
    });
    const first = await runCreateChain(CREATE_JOIN, kept, d, (n) => {
      kept = n;
    });
    expect(first).toMatchObject({
      ok: false,
      step: "program",
      message: "Saving the program did not finish: Max cap is too high.",
    });
    await runCreateChain(CREATE_JOIN, kept, d, (n) => {
      kept = n;
    });
    expect(d.createBrand).toHaveBeenCalledTimes(1);
    expect(d.join).toHaveBeenCalledTimes(1);
    expect(d.readProgram).toHaveBeenCalledTimes(1);
    expect(d.patchProgram).toHaveBeenCalledTimes(2);
  });

  it("4C: an existing brand is joined, nothing is created", async () => {
    const calls: string[] = [];
    const d = deps(calls);
    await runCreateChain(
      {
        brandId: "b-shopee",
        link: {
          kind: "join",
          partner: "involve",
          campaignId: "7208",
          countries: ["TH"],
        },
        program: () => new FormData(),
      },
      {},
      d,
      () => {},
    );
    expect(d.createBrand).not.toHaveBeenCalled();
    expect(d.saveCountries).not.toHaveBeenCalled();
    expect(d.join).toHaveBeenCalledWith(
      expect.objectContaining({
        picks: [{ country: "TH", brand_id: "b-shopee" }],
      }),
    );
  });

  it("Impact: the attach takes the place of the join", async () => {
    const calls: string[] = [];
    const d = deps(calls);
    await runCreateChain(
      {
        create: { form: new FormData(), countries: ["TH"] },
        link: {
          kind: "attach",
          body: {
            source: "impact",
            sync_mode: "manual",
            countries: ["Thailand"],
          },
        },
        program: () => new FormData(),
      },
      {},
      d,
      () => {},
    );
    expect(calls).toEqual([
      "POST /brand",
      "PUT /brand/b-new/countries",
      "POST /brand/b-new/integrations",
      "GET /offer/admin/p-impact",
      "PATCH /admin/update-offer/p-impact",
    ]);
  });

  it("without a link: POST /brand and PUT countries only", async () => {
    const calls: string[] = [];
    await runCreateChain(
      { create: { form: new FormData(), countries: [] } },
      {},
      deps(calls),
      () => {},
    );
    expect(calls).toEqual(["POST /brand", "PUT /brand/b-new/countries"]);
  });

  it("review H1: refuses to join a brand other than the one this page created", async () => {
    const calls: string[] = [];
    const d = deps(calls);
    const result = await runCreateChain(
      {
        brandId: "b-shopee",
        link: {
          kind: "join",
          partner: "involve",
          campaignId: "7208",
          countries: ["TH"],
        },
        program: () => new FormData(),
      },
      { brandId: "b-new", countriesSaved: false },
      d,
      () => {},
    );
    expect(result).toMatchObject({ ok: false, step: "link" });
    expect(d.join).not.toHaveBeenCalled();
    expect(d.patchProgram).not.toHaveBeenCalled();
  });
});
