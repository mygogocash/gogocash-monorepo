/**
 * The palette's lookup rules (#5796, slice 2b): which typed text is worth a
 * request, which menus may ask, and how the server's rows become palette
 * rows. Pure functions, so every rule has a test that goes red when it breaks.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  ADMIN_V2_LOOKUP_MAX_QUERY_LENGTH,
  ADMIN_V2_LOOKUP_MIN_QUERY_LENGTH,
  type AdminV2LookupMember,
  type AdminV2LookupRecord,
  type AdminV2LookupResponse,
} from "@gogocash/contracts";

import type { Permission } from "@/lib/rbac";
import { listRoles, roleCan } from "@/lib/rbac/roleStore";

import { formatDateTimeLine } from "../format";
import { memberLinks } from "../member/memberLinks";
import { visibleFrameSections, type FrameNavSection } from "./frameNav";
import {
  lookupQuery,
  lookupRows,
  lookupSummary,
  mayLookUp,
} from "./paletteLookupModel";

const MEMBER_ID = "665f0c0ffee00000000000a1";
const PAYOUT_ID = "665f0c0ffee00000000000d1";
const CLAIM_ID = "665f0c0ffee00000000000e1";
/** Noon UTC: the same calendar day in Bangkok, UTC and Los Angeles. */
const NOON = "2026-11-03T12:00:00.000Z";

const MEMBER: AdminV2LookupMember = {
  userId: MEMBER_ID,
  name: { displayName: "somchai.k", source: "username" },
  maskedEmail: "s***@example.com",
  maskedPhone: "***5678",
  market: "TH",
  status: "active",
  matchedBy: "name",
};

const CONVERSION: AdminV2LookupRecord = {
  kind: "partner_record",
  id: "763322654",
  userId: MEMBER_ID,
  orderNumber: "LZD-555",
  shopName: "Lazada TH",
  status: "approved",
  market: "TH",
  occurredAt: NOON,
  matchedBy: "order_number",
};
const PAYOUT: AdminV2LookupRecord = {
  kind: "payout",
  id: PAYOUT_ID,
  userId: MEMBER_ID,
  orderNumber: null,
  shopName: null,
  status: "pending",
  market: "TH",
  occurredAt: NOON,
  matchedBy: "record_id",
};
const CLAIM: AdminV2LookupRecord = {
  kind: "claim",
  id: CLAIM_ID,
  userId: null,
  orderNumber: "SHP-777",
  shopName: "Shopee TH",
  status: "pending",
  market: "TH",
  occurredAt: NOON,
  matchedBy: "record_id",
};

function answer(
  members: AdminV2LookupMember[],
  records: AdminV2LookupRecord[],
  extra: Partial<AdminV2LookupResponse> = {},
): AdminV2LookupResponse {
  return {
    members,
    membersMore: false,
    records,
    recordsMore: false,
    orderNumbersUnavailable: false,
    ...extra,
  };
}

function menuPaths(sections: readonly FrameNavSection[]): string[] {
  return sections.flatMap((section) =>
    section.groups.flatMap((group) => group.items.map((item) => item.path)),
  );
}

function text(row: { description: readonly { text: string }[] }): string {
  return row.description.map((part) => part.text).join(" · ");
}

describe("lookupQuery: the server's own rule, on the trimmed text", () => {
  it("sends the trimmed text from the minimum to the maximum length", () => {
    expect(lookupQuery("  somchai  ")).toBe("somchai");
    expect(lookupQuery("abc")).toBe("abc");
    const longest = "a".repeat(ADMIN_V2_LOOKUP_MAX_QUERY_LENGTH);
    expect(lookupQuery(longest)).toBe(longest);
  });

  it("matches the contract's bounds: one under the minimum and one over the maximum send nothing", () => {
    const under = "a".repeat(ADMIN_V2_LOOKUP_MIN_QUERY_LENGTH - 1);
    expect(lookupQuery(under)).toBeNull();
    expect(lookupQuery(`  ${under}  `)).toBeNull();
    expect(lookupQuery("a".repeat(ADMIN_V2_LOOKUP_MAX_QUERY_LENGTH + 1))).toBe(
      null,
    );
    expect(ADMIN_V2_LOOKUP_MIN_QUERY_LENGTH).toBe(3);
    expect(ADMIN_V2_LOOKUP_MAX_QUERY_LENGTH).toBe(120);
  });

  it("sends nothing for nothing or only spaces", () => {
    expect(lookupQuery("")).toBeNull();
    expect(lookupQuery("     ")).toBeNull();
  });

  it("counts characters as code points, as the server does", () => {
    const smile = String.fromCodePoint(0x1f600);
    expect(lookupQuery(smile.repeat(3))).toBe(smile.repeat(3));
    expect(lookupQuery(smile.repeat(2))).toBeNull();
    expect(
      lookupQuery(smile.repeat(ADMIN_V2_LOOKUP_MAX_QUERY_LENGTH)),
    ).not.toBe(null);
    expect(
      lookupQuery(smile.repeat(ADMIN_V2_LOOKUP_MAX_QUERY_LENGTH + 1)),
    ).toBeNull();
  });

  it("sends nothing for text with a control character inside", () => {
    expect(lookupQuery(`som${String.fromCharCode(7)}chai`)).toBeNull();
    expect(lookupQuery(`som${String.fromCharCode(9)}chai`)).toBeNull();
  });

  it("sends Thai text and a decomposed Vietnamese name, combining marks included", () => {
    expect(lookupQuery("สมชาย")).toBe("สมชาย");
    const decomposed = `Nguye${String.fromCodePoint(0x302, 0x303)}n`;
    expect(lookupQuery(decomposed)).toBe(decomposed);
  });
});

describe("mayLookUp: the menu's own sections decide, not a copy of the role rule", () => {
  /** What a result opens, and the permission whose absence hides that screen from the menu. */
  const SCREENS: ReadonlyArray<[Permission, string]> = [
    ["users:view", "/users"],
    ["conversion:view", "/conversion"],
    ["withdraw:view", "/withdraw"],
    ["brands:view", "/missing-orders"],
  ];

  it("is true for a menu that holds all four screens a result opens", () => {
    expect(mayLookUp(visibleFrameSections(() => true, "superadmin"))).toBe(
      true,
    );
  });

  it.each(SCREENS)(
    "is false for a role without %s, which hides %s from its menu (the API refuses such a role)",
    (permission, screen) => {
      const sections = visibleFrameSections((p) => p !== permission, "custom");
      // The menu itself hides exactly this screen, so the test rides the
      // menu's rule and holds no copy of it.
      expect(menuPaths(sections)).not.toContain(screen);
      expect(mayLookUp(sections)).toBe(false);
    },
  );

  it("is true for every built-in role, which the API admits on rank alone", () => {
    const roles = listRoles();
    expect(roles.length).toBeGreaterThan(0);
    for (const role of roles) {
      const sections = visibleFrameSections(
        (permission) => roleCan(role.id, permission),
        role.id,
      );
      expect(mayLookUp(sections), role.id).toBe(true);
    }
  });

  it("requires the same read permissions as POST /admin/lookup, read from the controller", () => {
    const source = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../../..",
        "apps/api/src/admin/lookup/admin-lookup.controller.ts",
      ),
      "utf8",
    );
    const start = source.indexOf("const ADMIN_LOOKUP_PERMISSIONS = [");
    const end = source.indexOf("] as const;", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const permissions = [
      ...source.slice(start, end).matchAll(/'([^']+)'/g),
    ].map((hit) => hit[1]);
    expect(SCREENS.map(([permission]) => permission).sort()).toEqual(
      [...permissions].sort(),
    );
    // The role floor sits on the same handler. Raising it (viewer -> a
    // higher rank) still admits every built-in role above, so this is the
    // pin that fails.
    const handler = source.slice(
      source.indexOf("@Post()"),
      source.indexOf("async lookup("),
    );
    expect(handler).toContain("@Post()");
    expect(
      [...handler.matchAll(/@Roles\(([^)]*)\)/g)].map((hit) => hit[1]),
    ).toEqual(["'viewer'"]);
  });

  it("reads the sections it is given: a menu without Withdraw requests is off whatever the role", () => {
    const all = visibleFrameSections(() => true, "superadmin");
    const without = all.map((section) => ({
      ...section,
      groups: section.groups.map((group) => ({
        ...group,
        items: group.items.filter((item) => item.path !== "/withdraw"),
      })),
    }));
    expect(menuPaths(without)).not.toContain("/withdraw");
    expect(mayLookUp(without)).toBe(false);
  });

  it("is false for no menu at all", () => {
    expect(mayLookUp([])).toBe(false);
  });
});

describe("lookupRows: only what the server sent, in the server's order", () => {
  it("draws a member from the name, the masked email and phone, the market and the status", () => {
    const [row] = lookupRows(answer([MEMBER], []));
    expect(row).toMatchObject({
      key: `member:${MEMBER_ID}`,
      group: "member",
      label: "somchai.k",
      labelPersonal: true,
      icon: "user",
      rememberId: MEMBER_ID,
    });
    expect(text(row)).toBe("Member · s***@example.com · ***5678 · TH · Active");
    // The masked values and nothing else are marked personal.
    expect(
      row.description.filter((part) => part.personal).map((part) => part.text),
    ).toEqual(["s***@example.com", "***5678"]);
  });

  it("opens a member at the member hub, by the hub's own address builder", () => {
    const [row] = lookupRows(answer([MEMBER], []));
    expect(row.href).toBe(memberLinks(MEMBER_ID, null, false).hub);
    expect(row.href).toBe(`/withdraw/${MEMBER_ID}`);
  });

  it("puts the member id as the label when the account has no name, and does not mark an id personal", () => {
    const [row] = lookupRows(
      answer([{ ...MEMBER, name: { displayName: null, source: null } }], []),
    );
    expect(row.label).toBe(MEMBER_ID);
    expect(row.labelPersonal).toBe(false);
  });

  it("says Disabled for a disabled member and leaves out a missing email, phone or market", () => {
    const [row] = lookupRows(
      answer(
        [
          {
            ...MEMBER,
            maskedEmail: null,
            maskedPhone: null,
            market: null,
            status: "disabled",
          },
        ],
        [],
      ),
    );
    expect(text(row)).toBe("Member · Disabled");
  });

  it("draws a partner record with its order number as the label, its shop, status, market and time", () => {
    const [row] = lookupRows(answer([], [CONVERSION]));
    expect(row).toMatchObject({
      key: "record:partner_record:763322654",
      group: "record",
      label: "LZD-555",
      labelPersonal: true,
      rememberId: "763322654",
    });
    expect(text(row)).toBe(
      `Conversion · Lazada TH · approved · TH · ${formatDateTimeLine(NOON)}`,
    );
    // The order number is the label's personal text; the shop is not.
    expect(row.description.some((part) => part.personal)).toBe(false);
  });

  it("falls back to the record id as the label when it has no order number, and does not mark an id personal", () => {
    const [row] = lookupRows(answer([], [PAYOUT]));
    expect(row.label).toBe(PAYOUT_ID);
    expect(row.labelPersonal).toBe(false);
    expect(text(row)).toBe(
      `Withdrawal · pending · TH · ${formatDateTimeLine(NOON)}`,
    );
  });

  it("opens each kind of record on its own screen, by ids and nothing else", () => {
    const rows = lookupRows(answer([], [CONVERSION, PAYOUT, CLAIM]));
    expect(rows.map((row) => row.href)).toEqual([
      "/conversion?key=conversion_id&search=763322654",
      `/withdraw/${MEMBER_ID}?section=withdrawals`,
      `/missing-orders?claim=${CLAIM_ID}`,
    ]);
    expect(text(rows[2])).toContain("Missing conversion");
  });

  it("opens a payout on its owner's Withdrawals, never on the member route with the payout's own id, which reads user ids only (the API answers 'User not found')", () => {
    const [row] = lookupRows(answer([], [PAYOUT]));
    expect(row.href).toBe(memberLinks(MEMBER_ID, null, false).withdrawals);
    expect(row.href).not.toContain(PAYOUT_ID);
  });

  it("opens a payout with no known owner on the Withdrawals list", () => {
    const [row] = lookupRows(answer([], [{ ...PAYOUT, userId: null }]));
    expect(row.href).toBe("/withdraw");
    const [blank] = lookupRows(answer([], [{ ...PAYOUT, userId: "  " }]));
    expect(blank.href).toBe("/withdraw");
  });

  it("puts members first and then records, each group in the order the server sent", () => {
    const second: AdminV2LookupMember = {
      ...MEMBER,
      userId: "665f0c0ffee00000000000a2",
    };
    const rows = lookupRows(
      answer([MEMBER, second], [PAYOUT, CONVERSION, CLAIM]),
    );
    expect(rows.map((row) => row.key)).toEqual([
      `member:${MEMBER_ID}`,
      "member:665f0c0ffee00000000000a2",
      `record:payout:${PAYOUT_ID}`,
      "record:partner_record:763322654",
      `record:claim:${CLAIM_ID}`,
    ]);
  });

  it("never shows a field the server did not send: an unmasked email or phone on the wire is never read", () => {
    const sneaky = {
      ...MEMBER,
      email: "somchai.full@example.com",
      phone: "+66812345678",
      mobile: "0812345678",
      firstName: "Somchai",
    } as unknown as AdminV2LookupMember;
    const rows = lookupRows(answer([sneaky], []));
    const everything = JSON.stringify(rows);
    for (const planted of [
      "somchai.full@example.com",
      "+66812345678",
      "0812345678",
      "Somchai",
    ]) {
      expect(everything).not.toContain(planted);
    }
  });

  it("puts no personal field in an address, a key or a remembered id", () => {
    const planted = {
      name: "Plantedname Leakington",
      email: "pl***@leak.test",
      phone: "***0042",
      order: "ORD-LEAK-123",
      shop: "Leakshop",
    };
    const rows = lookupRows(
      answer(
        [
          {
            ...MEMBER,
            name: { displayName: planted.name, source: "username" },
            maskedEmail: planted.email,
            maskedPhone: planted.phone,
          },
        ],
        [
          {
            ...CONVERSION,
            orderNumber: planted.order,
            shopName: planted.shop,
          },
          { ...CLAIM, orderNumber: planted.order, shopName: planted.shop },
          { ...PAYOUT, shopName: planted.shop },
        ],
      ),
    );
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      const holders = [
        row.href,
        decodeURIComponent(row.href),
        row.key,
        row.rememberId,
      ].join("\n");
      for (const value of Object.values(planted)) {
        expect(holders.toLowerCase()).not.toContain(value.toLowerCase());
      }
    }
  });

  it("encodes an id in its address", () => {
    const [row] = lookupRows(answer([], [{ ...CLAIM, id: "a/b c" }]));
    expect(row.href).toBe("/missing-orders?claim=a%2Fb%20c");
  });

  it("leaves out a record of a kind this build does not know, and lists a repeated row once", () => {
    const unknown = {
      ...CONVERSION,
      kind: "invoice",
    } as unknown as AdminV2LookupRecord;
    const rows = lookupRows(
      answer([MEMBER, MEMBER], [unknown, PAYOUT, PAYOUT]),
    );
    expect(rows.map((row) => row.key)).toEqual([
      `member:${MEMBER_ID}`,
      `record:payout:${PAYOUT_ID}`,
    ]);
  });

  it("draws a real-shape row with its optional keys missing", () => {
    const bareMember = {
      userId: MEMBER_ID,
      status: "active",
      matchedBy: "user_id",
    } as unknown as AdminV2LookupMember;
    const bareRecord = {
      kind: "payout",
      id: PAYOUT_ID,
      matchedBy: "record_id",
    } as unknown as AdminV2LookupRecord;
    const rows = lookupRows(answer([bareMember], [bareRecord]));
    expect(rows.map((row) => [row.label, text(row)])).toEqual([
      [MEMBER_ID, "Member · Active"],
      [PAYOUT_ID, "Withdrawal"],
    ]);
  });

  it("leaves out a time it cannot read", () => {
    const [row] = lookupRows(
      answer([], [{ ...CONVERSION, occurredAt: "not a time" }]),
    );
    expect(text(row)).toBe("Conversion · Lazada TH · approved · TH");
  });
});

describe("lookupSummary: what a screen reader hears, and the notes under the list", () => {
  it("counts members and records", () => {
    const both = answer([MEMBER, { ...MEMBER, userId: "x2" }], [PAYOUT]);
    expect(lookupSummary(lookupRows(both), both)).toEqual({
      words: "2 members and 1 record found.",
      notes: [],
    });
    const one = answer([MEMBER], []);
    expect(lookupSummary(lookupRows(one), one).words).toBe("1 member found.");
    const records = answer([], [CONVERSION, PAYOUT]);
    expect(lookupSummary(lookupRows(records), records).words).toBe(
      "2 records found.",
    );
  });

  it("says nothing matched, and claims nothing more", () => {
    const none = answer([], []);
    expect(lookupSummary(lookupRows(none), none)).toEqual({
      words: "No members or records match.",
      notes: [],
    });
  });

  it("says more match than are shown, when the server says so", () => {
    const more = answer([MEMBER], [], { membersMore: true });
    expect(lookupSummary(lookupRows(more), more).notes).toEqual([
      "More match than are shown. Type more to narrow the list.",
    ]);
    const recordsMore = answer([], [PAYOUT], { recordsMore: true });
    expect(lookupSummary(lookupRows(recordsMore), recordsMore).notes).toEqual([
      "More match than are shown. Type more to narrow the list.",
    ]);
  });

  it("says order numbers cannot be searched when the server could not run that read and found no record", () => {
    const unavailable = answer([MEMBER], [], { orderNumbersUnavailable: true });
    expect(lookupSummary(lookupRows(unavailable), unavailable).notes).toEqual([
      "Order numbers cannot be searched right now.",
    ]);
    // A record was found by its ID, so the gap does not touch this answer.
    const found = answer([], [PAYOUT], { orderNumbersUnavailable: true });
    expect(lookupSummary(lookupRows(found), found).notes).toEqual([]);
  });

  it("lists the more-note before the order-number note", () => {
    const both = answer([MEMBER], [], {
      membersMore: true,
      orderNumbersUnavailable: true,
    });
    expect(lookupSummary(lookupRows(both), both).notes).toEqual([
      "More match than are shown. Type more to narrow the list.",
      "Order numbers cannot be searched right now.",
    ]);
  });
});
