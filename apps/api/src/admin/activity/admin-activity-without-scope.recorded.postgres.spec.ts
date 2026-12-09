import type { RecordedRequest } from 'src/test-support/recorded-response';

import { describePgAdminF5Recorded } from '../admin-f5-pg-recording-kit';
import { usePgActivityRoutes } from '../admin-f5-activity-pg.helpers';
import {
  RECORDING_ADMIN,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import { AdminScopeService } from '../scope/admin-scope.service';
import {
  FAR_EXPIRY,
  activityRow,
  actorId,
  seededAt,
} from './testing/activity-recording-kit';

const caller: Row = structuredClone(RECORDING_ADMIN);
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const ADMIN_1 = {
  actor_type: 'admin',
  actor_id: actorId(1),
  actor_label: 'Synthetic Admin 1',
};

function world(): Row[] {
  return [
    activityRow(1, {
      occurred_at: seededAt(100),
      ...ADMIN_1,
      action: 'offer.updated',
      entity_type: 'offer',
      summary: 'A change in Vietnam',
      metadata: { market: 'VN' },
    }),
    activityRow(2, {
      occurred_at: seededAt(110),
      ...ADMIN_1,
      action: 'offer.updated',
      entity_type: 'offer',
      summary: 'A change in Thailand',
      metadata: { market: 'TH' },
    }),
    activityRow(3, {
      occurred_at: seededAt(120),
      ...ADMIN_1,
      action: 'fee.updated',
      entity_type: 'fee',
      summary: 'A change with no market',
      metadata: {},
    }),
    activityRow(4, {
      occurred_at: seededAt(130),
      ...ADMIN_1,
      action: 'member.lookup_viewed',
      entity_type: 'user',
      summary: 'A read in Thailand',
      metadata: { result_count: 1, market: 'TH' },
      access_kind: 'read',
      expire_at: FAR_EXPIRY,
    }),
  ];
}

const list: RecordedRequest = { method: 'GET', path: '/admin/activity' };
const exported: RecordedRequest = {
  method: 'GET',
  path: '/admin/activity/export',
};

describePgAdminF5Recorded(
  'admin audit log routes without the scope service, PG19 recorded parity (#6402 Part 2)',
  () => {
    jest.setTimeout(120_000);
    const { step } = usePgActivityRoutes(
      'admin-activity-without-scope',
      caller,
      world,
      { overrides: [[AdminScopeService, null]] },
    );

    step('100-a-country-team-lists-every-market-as-head-office', list, {
      as: THAILAND,
    });
    step('101-the-export-is-refused-before-any-read', exported, {
      as: THAILAND,
    });
    step(
      '102-a-caller-with-no-subject-is-refused-before-the-scope-check',
      exported,
      {
        as: { sub: '', username: '' },
      },
    );
  },
);
