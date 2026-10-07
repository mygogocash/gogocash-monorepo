import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Operator surface for claim-attaching an `unattributed_manual_link` row
 * (#3103 / #3108). Mirrors release-quarantined-conversion.spec.ts: decorator
 * wiring and required audit, not the ingest mechanism.
 */
const CONTROLLER = readFileSync(join(__dirname, 'admin.controller.ts'), 'utf8');
const SERVICE = readFileSync(join(__dirname, 'admin.service.ts'), 'utf8');

describe('claim-attach-conversion admin surface', () => {
  function endpointBlock(): string {
    const marker = "@Post('claim-attach-conversion')";
    const at = CONTROLLER.indexOf(marker);
    expect(at).toBeGreaterThan(-1);
    const roleAt = CONTROLLER.lastIndexOf('@Roles(', at);
    expect(roleAt).toBeGreaterThan(-1);
    const handlerEnd = CONTROLLER.indexOf('\n  }', at);
    return CONTROLLER.slice(roleAt, handlerEnd);
  }

  function serviceBlock(): string {
    return SERVICE.slice(
      SERVICE.indexOf('async claimAttachUnattributedConversion('),
      SERVICE.indexOf('async addManualConversion('),
    );
  }

  it('is gated at approver + conversion:manage', () => {
    const block = endpointBlock();
    expect(block).toContain("@Roles('approver')");
    expect(block).toContain("RequirePermission('conversion:manage')");
    expect(block).not.toContain("@Roles('superadmin')");
  });

  it('resolves a named actor rather than trusting the request body', () => {
    expect(endpointBlock()).toContain('requireAdminActor(request)');
  });

  it('commits the audit row with the claim-attach', () => {
    const block = serviceBlock();
    expect(block).toContain('afterApplyInTransaction');
    expect(block).toContain('this.adminActivity.appendRequired(activity');
    expect(block).toContain("action: 'conversion.claim_attach'");
  });

  it('accepts one conversion per request, not a batch', () => {
    const dto = readFileSync(
      join(__dirname, 'dto', 'claim-attach-conversion.dto.ts'),
      'utf8',
    );
    expect(dto).toContain('conversion_id: string;');
    expect(dto).toContain('user_id: string;');
    expect(dto).not.toContain('conversion_ids');
  });
});
