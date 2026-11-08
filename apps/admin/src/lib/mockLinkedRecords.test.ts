import { describe, expect, it } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import {
  LINKED_RECORDS_SAMPLE_1A,
  LINKED_RECORDS_SAMPLE_1E,
  LINKED_RECORDS_SAMPLE_MEMBER_ID,
  LINKED_RECORDS_SAMPLE_PARTIAL_QUERY,
  tryMockLinkedRecordsRequest,
} from "@/lib/mockLinkedRecords";

/**
 * A linked search as the page's client sends it: a POST with the search in
 * the body (#5862 P-L4), or the older GET with `?q=` an earlier admin build
 * still sends during the rollout.
 */
function search(q: string, method = "POST") {
  return method === "GET"
    ? {
        method,
        path: ["admin", "universal-search"],
        searchParams: new URLSearchParams({ q, limit: "10" }),
        body: undefined,
        role: "viewer",
      }
    : {
        method,
        path: ["admin", "universal-search"],
        searchParams: new URLSearchParams(),
        body: { q, limit: 10 },
        role: "viewer",
      };
}

describe("mockLinkedRecords (#4208)", () => {
  it("answers the sample member with a whole chain: click, partner record, claim, compensation and payout", () => {
    expect(
      tryMockLinkedRecordsRequest(search(LINKED_RECORDS_SAMPLE_MEMBER_ID)),
    ).toEqual({ status: 200, body: LINKED_RECORDS_SAMPLE_1A });
    const [chain] = LINKED_RECORDS_SAMPLE_1A.chains;
    expect(chain.taps).toHaveLength(1);
    expect(chain.conversions).toHaveLength(1);
    expect(chain.claims).toHaveLength(1);
    expect(chain.compensations).toHaveLength(1);
    expect(chain.payouts).toHaveLength(1);
    expect(LINKED_RECORDS_SAMPLE_1A.taps_unavailable).toBe(false);
    expect(LINKED_RECORDS_SAMPLE_1A.claims_unavailable).toBe(false);
  });

  it("answers the sample order number with a search whose clicks and claims could not be read", () => {
    expect(
      tryMockLinkedRecordsRequest(
        search(` ${LINKED_RECORDS_SAMPLE_PARTIAL_QUERY.toLowerCase()} `),
      ),
    ).toEqual({ status: 200, body: LINKED_RECORDS_SAMPLE_1E });
    expect(LINKED_RECORDS_SAMPLE_1E.taps_unavailable).toBe(true);
    expect(LINKED_RECORDS_SAMPLE_1E.claims_unavailable).toBe(true);
    expect(LINKED_RECORDS_SAMPLE_1E.chains[0].conversions).toHaveLength(1);
  });

  it("answers the older GET with ?q= the same way, for an admin build from before #5862", () => {
    expect(
      tryMockLinkedRecordsRequest(
        search(LINKED_RECORDS_SAMPLE_MEMBER_ID, "GET"),
      ),
    ).toEqual({ status: 200, body: LINKED_RECORDS_SAMPLE_1A });
  });

  it("leaves every other request to the general mock", () => {
    expect(tryMockLinkedRecordsRequest(search("5001"))).toBeNull();
    expect(
      tryMockLinkedRecordsRequest(
        search(LINKED_RECORDS_SAMPLE_MEMBER_ID, "PUT"),
      ),
    ).toBeNull();
    expect(
      tryMockLinkedRecordsRequest({
        ...search(LINKED_RECORDS_SAMPLE_MEMBER_ID),
        path: ["admin", "users"],
      }),
    ).toBeNull();
  });

  it("holds sample data only: example.com emails and masked phones", () => {
    for (const body of [LINKED_RECORDS_SAMPLE_1A, LINKED_RECORDS_SAMPLE_1E]) {
      for (const chain of body.chains) {
        expect(chain.member?.email).toMatch(/^[a-z]\*\*\*@example\.com$/);
        expect(chain.member?.mobile).toMatch(/^\*\*\*\d{4}$/);
      }
    }
  });

  it("is wired into handleMockApiRequest ahead of the general linked search", async () => {
    const sample = await handleMockApiRequest(
      search(LINKED_RECORDS_SAMPLE_MEMBER_ID),
    );
    expect(sample.status).toBe(200);
    expect((sample.body as { chains: unknown[] }).chains).toHaveLength(1);
    const general = await handleMockApiRequest(search("5001"));
    expect(
      (general.body as { chains: Array<{ matched_by: string[] }> }).chains[0]
        ?.matched_by,
    ).toContain("partner_record");
  });

  it("answers the POST for a viewer, as the API's viewer floor does, and the older GET too (#5862 P-L4)", async () => {
    for (const method of ["POST", "GET"]) {
      const general = await handleMockApiRequest(search("5001", method));
      expect([method, general.status]).toEqual([method, 200]);
      expect(
        (general.body as { chains: Array<{ matched_by: string[] }> }).chains[0]
          ?.matched_by,
      ).toContain("partner_record");
    }
  });
});
