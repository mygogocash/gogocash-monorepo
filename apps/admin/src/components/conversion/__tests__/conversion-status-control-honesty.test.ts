import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const tableSource = readFileSync(
  resolve(here, "../ConversionTable.tsx"),
  "utf8",
);
const createdTableSource = readFileSync(
  resolve(here, "../CreatedConversionTable.tsx"),
  "utf8",
);
const addFormSource = readFileSync(
  resolve(here, "../AddConversionForm.tsx"),
  "utf8",
);
const controllerSource = readFileSync(
  resolve(here, "../../../../../api/src/admin/admin.controller.ts"),
  "utf8",
);
const adminServiceSource = readFileSync(
  resolve(here, "../../../../../api/src/admin/admin.service.ts"),
  "utf8",
);
const statusLibSource = readFileSync(
  resolve(here, "../../../lib/conversionStatus.ts"),
  "utf8",
);
const apiStatusSource = readFileSync(
  resolve(here, "../../../../../api/src/common/conversion-status.ts"),
  "utf8",
);

/*
 * The conversion table used to render a status <select> whose onChange PATCHed
 * { conversion_status } to /admin/update-conversion/:id.
 *
 * That endpoint takes no @Body(). The body was discarded and the handler ran
 * `syncConversionByConversionId` — a provider re-pull, which the API README
 * names correctly as a "manual conversion sync trigger". So choosing "Approved"
 * showed a spinner, refreshed the list, and left the row exactly as the network
 * reported it, while reading to the operator as a completed approval. On a row
 * quarantined for attribution the re-pull re-quarantines it — the control was
 * most convincing precisely where it was most wrong.
 *
 * These tests pin the two halves of the honesty fix. They are source
 * assertions rather than render tests on purpose: the defect was a mismatch
 * between what the client SENDS and what the server READS, which no rendering
 * of either side alone can catch.
 */
describe("conversion status control honesty", () => {
  it("the table never sends a status body to the sync endpoint", () => {
    const patchCall = tableSource.slice(
      tableSource.indexOf("/admin/update-conversion/"),
    );
    // The PATCH must carry no payload — a body here is discarded server-side,
    // so sending one can only mislead the next reader.
    expect(patchCall.slice(0, 200)).not.toContain("conversion_status");
  });

  it("the table renders no control that claims to set a status", () => {
    // Invocation, not mention: the cell keeps a comment naming the old handler
    // so the history survives in the file where it happened.
    expect(tableSource).not.toMatch(/handleStatusChange\s*\(/);
    expect(tableSource).not.toMatch(/const\s+handleStatusChange/);
    // STATUS_OPTIONS may still be READ for labels, but never rendered as
    // selectable <option>s — that mapping was the deceptive control itself.
    // (Matching on "<select … STATUS_OPTIONS" instead would trip on the
    // comments that explain this change, which is why it is pinned to the map.)
    expect(tableSource).not.toMatch(/STATUS_OPTIONS\.map\s*\(/);
  });

  it("the status is still shown, including values no option covers", () => {
    // `quarantined` is a real stored value with no matching option. Blanking it
    // is how 362 quarantined conversions stayed invisible to operators.
    expect(tableSource).toContain("conversionStatusLabel");
    expect(tableSource).toMatch(/\?\?\s*status/);
  });

  /*
   * The guard on the other side. If someone later adds @Body() to make the
   * dropdown "work", they turn this screen into a pay-a-member control: a
   * balance is an aggregation over rows with status approved/paid, so approving
   * an unattributed conversion pays cashback the network never credited us for.
   * That is a money-path decision, and this test exists to make it a deliberate
   * one rather than a one-line fix.
   */
  it("the sync endpoint still takes no body — adding one is a money-path decision", () => {
    const handler = controllerSource.slice(
      controllerSource.indexOf("@Patch('update-conversion/:id')"),
    );
    expect(handler.slice(0, 300)).not.toContain("@Body(");
  });

  /*
   * The Release control (#1874) is the answer to the open question the comment
   * above poses — whether an operator may move an unattributed conversion. It
   * is deliberately NARROWER than the dropdown that was removed: the operator
   * chooses WHETHER to release, never WHAT status results. The row is restored
   * to the value it already carried before the attribution guard fired.
   *
   * These pin the two ways it could become dishonest: rendering where it
   * cannot act, and hiding that a release makes money payable.
   */
  it("the release control renders only where it can actually act", () => {
    // Conditioned on status, reason, a releasable original, and no stamped
    // refusal. Rendering it on the leftover 10 (4 network-rejected, 6
    // lifecycle-fenced) is a control that always refuses — the same erosion
    // the fake dropdown caused.
    expect(tableSource).toContain('list.conversion_status === "quarantined"');
    // SEC-9: every reason the API will release, and only those.
    expect(tableSource).toContain(
      "isReleasableQuarantineReason(list.flag_reason)",
    );
    expect(tableSource).toContain("isReleasableOriginalConversionStatus(");
    expect(tableSource).toContain("!list.release_refused_reason");
  });

  it("admin and API share the same two-status release allowlist without admin importing the API", () => {
    const adminAllowlist = statusLibSource.slice(
      statusLibSource.indexOf("RELEASABLE_QUARANTINE_ORIGINAL_STATUSES"),
      statusLibSource.indexOf("RELEASABLE_QUARANTINE_ORIGINAL_STATUSES") + 120,
    );
    const apiAllowlist = apiStatusSource.slice(
      apiStatusSource.indexOf("RELEASABLE_QUARANTINE_ORIGINAL_STATUSES"),
      apiStatusSource.indexOf("RELEASABLE_QUARANTINE_ORIGINAL_STATUSES") + 120,
    );
    expect(adminAllowlist).toContain('"approved"');
    expect(adminAllowlist).toContain('"pending"');
    expect(adminAllowlist).not.toContain("paid");
    expect(apiAllowlist).toContain("'approved'");
    expect(apiAllowlist).toContain("'pending'");
    expect(apiAllowlist).not.toContain("paid");
    // Admin must keep its own copy — a workspace import of apps/api would
    // couple the Next bundle to Nest.
    expect(statusLibSource).not.toMatch(/from\s+["'][^"']*apps\/api/);
    expect(tableSource).not.toMatch(/from\s+["'][^"']*apps\/api/);
  });

  it("admin and API release the same quarantine reasons without admin importing the API (SEC-9)", () => {
    const listed = (source: string, quote: string) => {
      const start = source.indexOf("RELEASABLE_QUARANTINE_REASONS = [");
      const body = source.slice(start, source.indexOf("]", start));
      return [...body.matchAll(new RegExp(`${quote}([a-z_]+)${quote}`, "g"))]
        .map((match) => match[1])
        .sort();
    };
    const expected = [
      "predates_mint",
      "unconfirmed_first_approval",
      "unmatched_attribution",
    ];
    expect(listed(statusLibSource, '"')).toEqual(expected);
    expect(listed(apiStatusSource, "'")).toEqual(expected);
    // Holds for other threats (out-of-range amounts, forged quest names,
    // activation mismatches) are never offered a Release button.
    expect(listed(statusLibSource, '"')).not.toContain("amount_out_of_range");
  });

  it("the conversion list projects the refusal stamp the Release control keys on", () => {
    expect(adminServiceSource).toContain(
      "release_refused_reason: '$raw.release_refused_reason'",
    );
  });

  it("the release control names the status it will restore", () => {
    // Two thirds of the #1874 backlog restore to `approved` — payable
    // immediately. A bare "Release" label hides that; the operator must see
    // the outcome before clicking, not after.
    expect(tableSource).toMatch(/Release → \$\{conversionStatusLabel\(/);
  });

  it("the release posts to its own endpoint, never the body-less sync route", () => {
    const releaseCall = tableSource.slice(
      tableSource.indexOf("/admin/release-quarantined-conversion"),
    );
    expect(releaseCall.slice(0, 200)).toContain("conversion_id");
    // It must not smuggle a status: the server derives it, and a status here
    // would be the pay-a-member control wearing a different name.
    expect(releaseCall.slice(0, 200)).not.toContain("conversion_status");
  });

  it("a refusal is surfaced to the operator, not swallowed as success", () => {
    // The endpoint returns 200 with { released: false, reason } for every
    // refusal. Treating 200 as success is exactly how the old dropdown lied.
    expect(tableSource).toContain("data?.released === true");
    expect(tableSource).toMatch(/Not released: \$\{/);
  });

  it("Created Conversion is read-only because the sync endpoint cannot apply edits", () => {
    expect(createdTableSource).not.toContain("/admin/update-conversion/");
    expect(createdTableSource).not.toContain("Update conversion");
    expect(createdTableSource).not.toMatch(/STATUS_OPTIONS\.map\s*\(/);
    expect(createdTableSource).toContain("affiliate_remarks");
  });

  it("the add form promises review, not a nonexistent approval/status action", () => {
    expect(addFormSource).not.toMatch(/Approve it from Created Conversion/i);
    expect(addFormSource).not.toMatch(/status updates/i);
    expect(addFormSource).toContain("provider sync is not approval");
    expect(addFormSource).toContain("/conversion?tab=created");
    expect(addFormSource).toMatch(/Order ID[\s\S]{0,120}text-error-500/);
  });
});
