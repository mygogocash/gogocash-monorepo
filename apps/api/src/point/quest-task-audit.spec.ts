import { UnauthorizedException } from '@nestjs/common';

import { requireAdminActor } from '../admin/activity/admin-activity.actor';

/**
 * #1300 — mid-campaign quest task edits must leave a forensic record.
 *
 * The capability that unfreezes task economics while a campaign runs
 * (`can_edit_task_economics_live`) already shipped; what was missing was the
 * audit trail the issue also asked for. These pin the two properties that make
 * that record trustworthy:
 *
 *   1. it is attributable — an admin token with no stable subject is refused
 *      rather than writing an anonymous row;
 *   2. it is transactional — the append runs inside the mutation's session, so
 *      a failed forensic write aborts the edit instead of letting a privileged
 *      change commit unrecorded.
 */
describe('quest task mid-campaign audit (#1300)', () => {
  describe('attribution', () => {
    it('resolves the admin identity from guard-populated claims', () => {
      const actor = requireAdminActor({
        user: { sub: 'admin-123', username: 'kirsah', role: 'superadmin' },
      });

      expect(actor.id).toBe('admin-123');
      expect(actor.label).toBeTruthy();
    });

    it('refuses a token with no stable subject rather than auditing anonymously', () => {
      // Fail closed: an audit row with no actor is worse than a refused edit,
      // because it looks like a record while naming nobody.
      expect(() => requireAdminActor({ user: { username: 'kirsah' } })).toThrow(
        UnauthorizedException,
      );
      expect(() => requireAdminActor({ user: {} })).toThrow(
        UnauthorizedException,
      );
      expect(() => requireAdminActor({})).toThrow(UnauthorizedException);
      expect(() => requireAdminActor(undefined)).toThrow(UnauthorizedException);
    });
  });

  describe('wiring', () => {
    const serviceSource = require('node:fs').readFileSync(
      require('node:path').join(__dirname, 'point.service.ts'),
      'utf8',
    );
    const mongoAdapterSource = require('node:fs').readFileSync(
      require('node:path').join(__dirname, 'point-store.mongo.adapter.ts'),
      'utf8',
    );
    // Read code, not prose: a comment naming appendRequired is not a call.
    const serviceCode = serviceSource.replace(/\/\/.*$/gm, '');
    const mongoAdapterCode = mongoAdapterSource.replace(/\/\/.*$/gm, '');

    it('appends inside the session so a failed audit aborts the edit', () => {
      expect(serviceCode).toContain(
        'await this.adminActivity.appendRequired(auditInput, session',
      );
    });

    it('records only mid-campaign edits, and only after the write landed', () => {
      // Before start the change is still a draft; after the window closes the
      // policy refuses outright. Guarding on campaignWasRunning keeps the audit
      // to the case the issue is about.
      expect(serviceCode).toContain(
        'if (economicChange && campaignWasRunning)',
      );
      // Placed after the CAS-guarded updateQuestTasks write, so a lost update
      // cannot leave a phantom audit row behind.
      expect(mongoAdapterCode).toContain('findOneAndUpdate');
      const writeAt = serviceCode.indexOf('this.store().updateQuestTasks(');
      const auditAt = serviceCode.indexOf(
        'if (economicChange && campaignWasRunning)',
      );
      expect(writeAt).toBeGreaterThan(-1);
      expect(auditAt).toBeGreaterThan(writeAt);
    });

    it('carries a stable action name so the trail is queryable', () => {
      expect(serviceCode).toContain("'quest.tasks.updated_mid_campaign'");
      expect(serviceCode).toContain("entity_type: 'quest'");
    });
  });
});
