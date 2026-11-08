import { describe, expect, it } from "vitest";

import {
  emptyUniversalSearchResult,
  type UniversalSearchChain,
  type UniversalSearchResult,
} from "@/lib/api/universalSearchApi";
import {
  LINKED_RECORDS_SAMPLE_1A,
  LINKED_RECORDS_SAMPLE_1E,
} from "@/lib/mockLinkedRecords";

import { EMPTY_VALUE } from "../format";
import {
  ORDER_CLAIMS_ONLY,
  ORDER_RULE,
  chainEntries,
  chainMemberName,
  chainTitle,
  emptyChainText,
  foundLine,
  memberFacts,
  nothingFoundText,
  orderNumberLine,
  partialFailure,
  resultNotes,
} from "./linkedRecordsModel";

/** Pinned as words, not imported: what the no-result lines say the search accepts (#5707). */
const MATCH_RULE =
  "The search matches a whole ID, email, phone number or order number, never a name or part of one.";
const NOT_SEARCHABLE_LINE = `${MATCH_RULE} Check what you typed.`;
/** "Nothing found" names what the server read the search as (#5707 review round 1 L2). */
const NOTHING_FOUND_ID = `${MATCH_RULE} Check the ID you typed.`;
const NOTHING_FOUND_EMAIL = `${MATCH_RULE} Check the email you typed.`;
const NOTHING_FOUND_PHONE = `${MATCH_RULE} Check the phone number you typed.`;

const WHOLE: UniversalSearchChain = LINKED_RECORDS_SAMPLE_1A.chains[0];

function chain(over: Partial<UniversalSearchChain> = {}): UniversalSearchChain {
  return {
    member: null,
    member_missing: false,
    matched_by: [],
    conversions: [],
    claims: [],
    taps: [],
    payouts: [],
    compensations: [],
    ...over,
  };
}

function result(
  over: Partial<UniversalSearchResult> = {},
): UniversalSearchResult {
  return { ...emptyUniversalSearchResult("x"), ...over };
}

describe("chainEntries: the chain as a timeline", () => {
  it("reads oldest first: click, partner record, claim, compensation, payout", () => {
    const entries = chainEntries(WHOLE);
    expect(entries.map((entry) => entry.label)).toEqual([
      "Click",
      "Partner record",
      "Claim",
      "Compensation",
      "Payout",
    ]);
    expect(entries.map((entry) => entry.id)).toEqual([
      "t_66f1c2a9e4b07d3a1c5e8f40",
      "763322654",
      "66f1c2a9e4b07d3a1c5e8f01",
      "66f1c2a9e4b07d3a1c5e8f70",
      "66f1c2a9e4b07d3a1c5e8f60",
    ]);
    expect(entries.map((entry) => entry.href)).toEqual([
      null,
      "/conversion?key=conversion_id&search=763322654",
      "/missing-orders?claim=66f1c2a9e4b07d3a1c5e8f01",
      null,
      "/withdraw/66f1c2a9e4b07d3a1c5e8f60",
    ]);
    expect(entries[0]).toMatchObject({
      pill: { label: "Link made", tone: "positive" },
      facts: "Involve · flow affiliate tracking link · offer 5031",
      copyLabel: "Copy click ID t_66f1c2a9e4b07d3a1c5e8f40",
    });
    expect(entries[1]).toMatchObject({
      pill: { status: "Approved" },
      facts:
        "Shopee TH - CPS · order 1234567890120001 · from click t_66f1c2a9e4b07d3a1c5e8f40",
      openLabel: "Open partner record 763322654",
    });
    expect(entries[2]).toMatchObject({
      pill: { status: "Submitted" },
      facts: "Shopee TH · order 1234567890120001 · partner record approved",
    });
    expect(entries[3]).toMatchObject({
      pill: null,
      facts: "50.00 THB · order 1234567890120001 · Shopee TH · Involve",
    });
    expect(entries[4]).toMatchObject({
      pill: { status: "Paid" },
      facts: "Net 1,290.00 THB",
    });
  });

  it("puts a row with no date last, in the chain's kind order", () => {
    const entries = chainEntries(
      chain({
        payouts: [
          {
            _id: "p1",
            status: "pending",
            created_at: "2026-10-01T00:00:00.000Z",
          },
        ],
        taps: [{ _id: "a1", result: "failure" }],
        claims: [{ _id: "c1", status: "pending" }],
      }),
    );
    expect(entries.map((entry) => entry.kind)).toEqual([
      "payout",
      "click",
      "claim",
    ]);
    expect(entries[1].when).toBe(EMPTY_VALUE);
    expect(entries[1].pill).toEqual({ label: "Link failed", tone: "danger" });
    expect(entries[2].pill).toEqual({ status: "New" });
  });

  it.each([
    ["approved", { status: "Approved" }],
    ["pending", { status: "Pending" }],
    ["rejected", { status: "Rejected" }],
    ["quarantined", { label: "Held", tone: "review" }],
    ["processing", { label: "Processing", tone: "neutral" }],
    ["reversed", { label: "Reversed", tone: "neutral" }],
    ["cancelled", { label: "Cancelled", tone: "neutral" }],
    ["declined", { label: "Declined", tone: "neutral" }],
  ] as const)(
    "given a partner record %s > then it reads as the Conversions page words it (#5214)",
    (status, pill) => {
      expect(
        chainEntries(
          chain({ conversions: [{ conversion_id: "1", status }] }),
        )[0].pill,
      ).toEqual(pill);
    },
  );

  it("given a partner record with no status > then it shows no pill", () => {
    expect(
      chainEntries(chain({ conversions: [{ conversion_id: "1" }] }))[0].pill,
    ).toBeNull();
  });

  it("keeps an unknown claim status in its own words on a neutral pill", () => {
    expect(
      chainEntries(chain({ claims: [{ _id: "c1", status: "on_hold" }] }))[0]
        .pill,
    ).toEqual({ label: "On hold", tone: "neutral" });
  });

  it("reads an expired payout as Expired, as the Withdraw page does", () => {
    expect(
      chainEntries(
        chain({
          payouts: [
            {
              _id: "p1",
              status: "rejected",
              rejection_code: "payout_details_expired",
            },
          ],
        }),
      )[0].pill,
    ).toEqual({ status: "Expired" });
  });

  it("cuts money to 2 decimals and never rounds (#3106)", () => {
    expect(
      chainEntries(
        chain({
          payouts: [
            { _id: "p1", status: "paid", amount_net: 24.958, currency: "THB" },
          ],
        }),
      )[0].facts,
    ).toBe("Net 24.95 THB");
  });
});

describe("the member card", () => {
  it("names the member by username (D3) and lists the masked contacts, country and match", () => {
    expect(chainTitle(WHOLE)).toBe("somchai.j");
    expect(chainMemberName(WHOLE)).toBe("somchai.j");
    expect(
      chainTitle(chain({ member: { _id: "m1", username: " mali.t " } })),
    ).toBe("mali.t");
    expect(memberFacts(WHOLE)).toEqual([
      { label: "Email", value: "s***@example.com" },
      { label: "Phone", value: "***5678" },
      { label: "Country", value: "Thailand" },
      { label: "Matched by", value: "member" },
    ]);
  });

  it("names a member with no username by the user ID, never the masked email (D3)", () => {
    const noName = chain({
      member: { _id: "66f1c2a9e4b07d3a1c5e8f2a", email: "a***@example.com" },
    });
    const blank = chain({
      member: {
        _id: "66f1c2a9e4b07d3a1c5e8f2b",
        username: "   ",
        email: "b***@example.com",
      },
    });
    expect(chainTitle(noName)).toBe("66f1c2a9e4b07d3a1c5e8f2a");
    expect(chainTitle(blank)).toBe("66f1c2a9e4b07d3a1c5e8f2b");
    expect(chainMemberName(noName)).toBeNull();
    expect(chainMemberName(blank)).toBeNull();
  });

  it("never names a member with a placeholder: no username and no email is the user ID (D3)", () => {
    expect(
      chainTitle(chain({ member: { _id: "66f1c2a9e4b07d3a1c5e8f2c" } })),
    ).toBe("66f1c2a9e4b07d3a1c5e8f2c");
  });

  it("names a chain with no member by what is missing", () => {
    expect(chainTitle(chain({ member_missing: true }))).toBe(
      "Member record not found",
    );
    expect(chainTitle(chain())).toBe("Records with no linked member");
    expect(chainMemberName(chain())).toBeNull();
    expect(memberFacts(chain({ matched_by: ["tap", "order_key"] }))).toEqual([
      {
        label: "Matched by",
        value: "click, order number on a partner record",
      },
    ]);
  });

  it("counts members apart from records with no member", () => {
    expect(foundLine([WHOLE])).toBe("1 member found");
    expect(foundLine([WHOLE, chain({ member: { _id: "m2" } }), chain()])).toBe(
      "2 members found · 1 with no member record",
    );
  });
});

describe("partialFailure: what the search could not read (1E)", () => {
  it("names each unreadable part in chain order", () => {
    expect(partialFailure(LINKED_RECORDS_SAMPLE_1E)).toEqual({
      what: "clicks and claims",
      reason:
        "Clicks and claims could not be read just now, so the chain below is missing them. Try again in a moment.",
    });
    expect(
      partialFailure(
        result({
          taps_unavailable: true,
          claims_unavailable: true,
          compensations_unavailable: true,
          order_key_unavailable: true,
        }),
      ),
    ).toEqual({
      what: "clicks, claims and compensations",
      reason:
        "Clicks, claims and compensations could not be read just now, so the search may have missed records. Try again in a moment.",
    });
  });

  it.each([
    [{ taps_unavailable: true }, "clicks"],
    [{ claims_unavailable: true }, "claims"],
    [{ compensations_unavailable: true }, "compensations"],
  ] as const)("given only %j > then it names %s (#5214)", (flags, what) => {
    expect(partialFailure(result(flags))?.what).toBe(what);
  });

  it("given only order_key_unavailable > then it is no failure: the order-number line says claims only and promises no retry (#5214)", () => {
    const claimsOnly = result({
      searched_as: ["order_number"],
      order_key_unavailable: true,
    });
    expect(partialFailure(claimsOnly)).toBeNull();
    expect(orderNumberLine(claimsOnly)).toBe(ORDER_CLAIMS_ONLY);
    expect(nothingFoundText(claimsOnly)).toBe(ORDER_CLAIMS_ONLY);
    expect(ORDER_CLAIMS_ONLY).not.toMatch(/try again/i);
    expect(ORDER_CLAIMS_ONLY).toContain(
      "search its partner record ID or its member",
    );
    expect(orderNumberLine(result({ searched_as: ["order_number"] }))).toBe(
      ORDER_RULE,
    );
    expect(orderNumberLine(result({ searched_as: ["member_id"] }))).toBeNull();
  });

  it("is null when every part was read; hidden compensations and a cut list are notes", () => {
    expect(partialFailure(LINKED_RECORDS_SAMPLE_1A)).toBeNull();
    const notes = result({ compensations_hidden: true, truncated: true });
    expect(partialFailure(notes)).toBeNull();
    expect(resultNotes(notes)).toEqual([
      "Compensations are not shown: your role cannot open the Rewards and compensation history.",
      "Only the most recent linked records are shown. Open a record's screen for the full list.",
    ]);
  });
});

describe("emptyChainText: a member card with no linked rows (#5214)", () => {
  it("given every part read > then nothing is linked yet", () => {
    expect(emptyChainText(result())).toBe(
      "No clicks, partner records, claims or payouts are linked yet.",
    );
  });

  it("given a partial read > then it names what could not be read, never linked yet", () => {
    expect(
      emptyChainText(
        result({ taps_unavailable: true, claims_unavailable: true }),
      ),
    ).toBe(
      "No linked records were found. Clicks and claims could not be read just now, so some may be missing.",
    );
  });
});

describe("nothingFoundText (1D)", () => {
  it("gives the order-number rule, says text is not searchable, or asks to check the ID", () => {
    expect(nothingFoundText(result({ searched_as: ["order_number"] }))).toBe(
      ORDER_RULE,
    );
    expect(nothingFoundText(result())).toBe(NOT_SEARCHABLE_LINE);
    expect(nothingFoundText(result({ searched_as: ["member_id"] }))).toBe(
      NOTHING_FOUND_ID,
    );
  });

  // What the server reads a search as (classifyUniversalQuery,
  // universal-search.service.spec.ts): an email alone, a phone alone, t_<id>
  // alone, or a 24-hex ID as four kinds of ID (#5707 review round 1 L2).
  it.each([
    ["an email", ["email"], NOTHING_FOUND_EMAIL],
    ["a phone number", ["phone"], NOTHING_FOUND_PHONE],
    ["a click ID", ["tap_id"], NOTHING_FOUND_ID],
    [
      "a 24-hex ID",
      ["member_id", "claim_id", "tap_id", "payout_id"],
      NOTHING_FOUND_ID,
    ],
    ["a partner record ID", ["partner_record"], NOTHING_FOUND_ID],
    [
      "a phone that is also a partner record ID",
      ["phone", "partner_record"],
      NOT_SEARCHABLE_LINE,
    ],
  ] as const)(
    "given %s that finds nothing > then the line names what to check",
    (_, kinds, line) => {
      expect(nothingFoundText(result({ searched_as: [...kinds] }))).toBe(line);
    },
  );

  it("given an email that finds nothing > then it never asks to check a number", () => {
    expect(nothingFoundText(result({ searched_as: ["email"] }))).not.toContain(
      "number you typed",
    );
  });
});
