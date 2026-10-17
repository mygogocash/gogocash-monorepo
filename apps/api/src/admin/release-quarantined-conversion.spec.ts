import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The operator-facing surface for releasing an `unmatched_attribution`
 * quarantine (#1874).
 *
 * The mechanism and its ten refusals are covered by
 * `conversion-quarantine-release.spec.ts`. What this pins is the part only the
 * admin layer can get wrong: **who may call it**, and **that the audit commits
 * with the release**.
 *
 * The controller is read as source rather than instantiated because the
 * property under test is the decorator wiring itself — a Nest test harness
 * would exercise the handler while proving nothing about the guard that
 * protects it.
 */
const CONTROLLER = readFileSync(join(__dirname, 'admin.controller.ts'), 'utf8');
const SERVICE = readFileSync(join(__dirname, 'admin.service.ts'), 'utf8');

describe('release-quarantined-conversion admin surface', () => {
  /**
   * Exactly this route's decorators — from the `@Roles` immediately above it to
   * the end of its handler. A wider slice picked up the neighbouring
   * add-conversion route's `@Roles('superadmin')` and made the negative
   * assertion below fail for the wrong reason.
   */
  function endpointBlock(): string {
    const marker = "@Post('release-quarantined-conversion')";
    const at = CONTROLLER.indexOf(marker);
    expect(at).toBeGreaterThan(-1);
    const roleAt = CONTROLLER.lastIndexOf('@Roles(', at);
    expect(roleAt).toBeGreaterThan(-1);
    const handlerEnd = CONTROLLER.indexOf('\n  }', at);
    return CONTROLLER.slice(roleAt, handlerEnd);
  }

  it('is gated at approver — a mutation, never reachable by a viewer', () => {
    expect(endpointBlock()).toContain("@Roles('approver')");
  });

  it('is NOT gated at superadmin', () => {
    // Deliberate, and the add-conversion route states the reasoning: minting
    // value from nothing is a larger authority than moving an existing row
    // between states. This moves a row, like withdrawal approval — `approver`.
    // Pinned so a future tightening is a decision rather than a drift.
    expect(endpointBlock()).not.toContain("@Roles('superadmin')");
  });

  it('resolves a named actor rather than trusting the request body', () => {
    // The reviewer is taken from the authenticated admin, so a caller cannot
    // attribute a release to someone else.
    expect(endpointBlock()).toContain('requireAdminActor(request)');
  });

  it('commits the audit row inside the release transaction', () => {
    const block = SERVICE.slice(
      SERVICE.indexOf('async releaseQuarantinedConversion('),
      SERVICE.indexOf('async addManualConversion('),
    );

    // `appendRequired`, not a fire-and-forget append: a release that cannot be
    // attributed to a named reviewer must not commit at all.
    expect(block).toContain('afterApplyInTransaction');
    expect(block).toContain('this.adminActivity.appendRequired(activity');
    expect(block).toContain("action: 'conversion.quarantine_release'");
  });

  it('records which hold was released, now that more than one kind is releasable (SEC-9)', () => {
    const block = SERVICE.slice(
      SERVICE.indexOf('async releaseQuarantinedConversion('),
      SERVICE.indexOf('async addManualConversion('),
    );
    expect(block).toContain('flag_reason: heldFor');
    expect(block).not.toContain('Released unmatched_attribution quarantine');
  });

  it('passes the authenticated actor through as the reviewer', () => {
    const block = SERVICE.slice(
      SERVICE.indexOf('async releaseQuarantinedConversion('),
      SERVICE.indexOf('async addManualConversion('),
    );
    expect(block).toContain('reviewedBy: actor.label || actor.id');
  });

  it('reports a refusal instead of throwing, so the reason reaches the operator', () => {
    const block = SERVICE.slice(
      SERVICE.indexOf('async releaseQuarantinedConversion('),
      SERVICE.indexOf('async addManualConversion('),
    );
    // A refusal is a legitimate answer about that row, not a fault. The
    // operator needs to know WHICH one — `original_status_not_releasable`
    // means the network had already rejected it.
    expect(block).toContain('released: false');
    expect(block).toContain('reason: result.reason');
  });

  it('accepts one conversion per request, not a batch', () => {
    // The backlog splits into evidence classes warranting different
    // decisions; a bulk endpoint invites releasing them as one sweep.
    const dto = readFileSync(
      join(__dirname, 'dto', 'release-quarantined-conversion.dto.ts'),
      'utf8',
    );
    expect(dto).toContain('conversion_id: string;');
    expect(dto).not.toContain('conversion_ids');
  });
});
