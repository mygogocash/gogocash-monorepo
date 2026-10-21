import { currentPrivacyNoticeMarkdown } from '../../../app/src/legal/currentPrivacyNoticeMarkdown';
import { REFERRAL_VISIT_DEVICES } from '../user/referral-device';
import { REFERRAL_MEMBER_STEPS } from '../user/referral-member-step';
import { REFERRAL_VIEW_RETENTION_DAYS } from '../user/referral-view-id';
import {
  REFERRAL_VISIT_STEPS,
  REFERRAL_VISIT_TRAIL_CAP,
} from '../user/referral-visit';
import { ReferralFunnelDaySchema } from '../user/schemas/referral-funnel-day.schema';
import {
  REFERRAL_LINK_OPEN_RETENTION_DAYS,
  ReferralLinkOpenSchema,
} from '../user/schemas/referral-link-open.schema';
import { ReferralVisitSchema } from '../user/schemas/referral-visit.schema';

/**
 * #2819 step 5 — Privacy Notice 4.8 describes exactly what the invite funnel
 * records about someone who opens an invitation link without an account.
 *
 * Invitation tracking is always on (#3101), so the notice is the only thing
 * standing between this code and an undisclosed record about a stranger. These
 * pins fail when the code and the notice drift apart in either direction: a new
 * field, step, or retention period means the notice (and its Legal Management
 * revision) has to change in the same PR.
 */

const EN_HEADING = '### 4.8 Opening an invitation link without an account';
const TH_HEADING = '### 4.8 การเปิดลิงก์คำเชิญโดยยังไม่มีบัญชี';

function section(heading: string): string {
  const start = currentPrivacyNoticeMarkdown.indexOf(heading);
  const end = currentPrivacyNoticeMarkdown.indexOf('\n## 5.', start);
  return start === -1 || end === -1
    ? ''
    : currentPrivacyNoticeMarkdown.slice(start, end);
}

function schemaFields(schema: { paths: Record<string, unknown> }): string[] {
  return Object.keys(schema.paths)
    .filter((path) => !['_id', '__v', 'createdAt', 'updatedAt'].includes(path))
    .map((path) => path.split('.')[0])
    .filter((path, index, all) => all.indexOf(path) === index)
    .sort();
}

describe('Privacy Notice 4.8 matches the invite funnel code', () => {
  const en = section(EN_HEADING);
  const th = section(TH_HEADING);

  it('is present in both languages', () => {
    expect(en).not.toBe('');
    expect(th).not.toBe('');
  });

  it('states the visitor record retention the code enforces', () => {
    expect(REFERRAL_VIEW_RETENTION_DAYS).toBe(90);
    expect(en).toContain(
      `deleted automatically ${REFERRAL_VIEW_RETENTION_DAYS} days after your last activity on the invitation`,
    );
    expect(th).toContain(
      `ครบ ${REFERRAL_VIEW_RETENTION_DAYS} วันนับจากกิจกรรมครั้งล่าสุดของท่านบนคำเชิญ`,
    );
    expect(currentPrivacyNoticeMarkdown).toContain(
      `| **${REFERRAL_VIEW_RETENTION_DAYS} days** from the last activity on the invitation;`,
    );
    expect(currentPrivacyNoticeMarkdown).toContain(
      `| **${REFERRAL_VIEW_RETENTION_DAYS} วัน** นับจากกิจกรรมครั้งล่าสุดบนคำเชิญ`,
    );
  });

  it('states the link-open retention and the trail cap the code enforces', () => {
    expect(en).toContain(
      `is deleted after ${REFERRAL_LINK_OPEN_RETENTION_DAYS} days`,
    );
    expect(th).toContain(
      `จะถูกลบเมื่อครบ ${REFERRAL_LINK_OPEN_RETENTION_DAYS} วัน`,
    );
    expect(en).toContain(`up to the latest ${REFERRAL_VISIT_TRAIL_CAP}`);
    expect(th).toContain(`สูงสุด ${REFERRAL_VISIT_TRAIL_CAP} รายการล่าสุด`);
  });

  it('names only device words the code can actually store', () => {
    for (const example of ['iPhone', 'Samsung', 'Android', 'Windows']) {
      expect(REFERRAL_VISIT_DEVICES).toContain(example.toLowerCase());
      expect(en).toContain(example);
      expect(th).toContain(example);
    }
  });

  it('lists the steps the funnel records, visitor and member', () => {
    // Visitor-side steps, in the order 4.8 lists them. A new one needs the
    // notice's list of "steps you reached" updated in both languages.
    expect(
      REFERRAL_VISIT_STEPS.slice(
        0,
        REFERRAL_VISIT_STEPS.indexOf('signup_completed'),
      ),
    ).toEqual([
      'link_opened',
      'inviter_shown',
      'consent_shown',
      'consent_declined',
      'consent_accepted',
      'signup_started',
    ]);
    // Added after sign-up; 4.8 names all three.
    expect([...REFERRAL_MEMBER_STEPS]).toEqual([
      'phone_verified',
      'first_activation',
      'first_conversion_approved',
    ]);
    expect(en).toContain(
      'phone number verification, first Cashback activation, and first approved Cashback',
    );
  });

  it('describes every field the three collections hold, and no others', () => {
    // A new field on any of these is new personal data about a stranger, or
    // a new statistic, and 4.8 must say so before it ships.
    expect(schemaFields(ReferralVisitSchema)).toEqual([
      'consent_granted',
      'converted_at',
      'converted_user_id',
      'device',
      'expires_at',
      'first_seen_at',
      'last_seen_at',
      'link_shape',
      'referral_code',
      'steps_reached',
      'trail',
      'view_id',
    ]);
    expect(schemaFields(ReferralLinkOpenSchema)).toEqual([
      'expires_at',
      'link_shape',
      'referral_code',
      'resolved',
    ]);
    expect(schemaFields(ReferralFunnelDaySchema)).toEqual([
      'consent_granted',
      'count',
      'day',
      'device',
      'step',
    ]);
    expect(en).toContain(
      'The record does not contain your name, email address, telephone number, IP address, or full browser details.',
    );
  });
});
