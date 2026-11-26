import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import type { RecordedRequest } from 'src/test-support/recorded-response';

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
  useActivityRoutes,
} from './testing/activity-recording-kit';

/**
 * #6402 Part 2: the two audit-log routes when no `AdminScopeService` reaches
 * the controller (its `@Optional()` dependency), recorded on today's code
 * before Part 3. `AdminActivityModule` always imports the scope module, so in
 * the app the controller always has it; here the real module is booted with
 * the scope service replaced by `null`, the value the controller's
 * `this.adminScope` check reads as missing. The list then reads as head
 * office, whatever the caller's countries, and the export is refused
 * (`admin-activity.controller.ts`: "without the scope service the export is
 * refused"), after the caller's identity is checked and before any read.
 * The routes with the scope service are in `admin-activity.recorded.mongo.spec.ts`;
 * the kit is `testing/activity-recording-kit.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const caller: Row = structuredClone(RECORDING_ADMIN);
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const ADMIN_1 = {
  actor_type: 'admin',
  actor_id: actorId(1),
  actor_label: 'Synthetic Admin 1',
};

/** A change in each market, one with no market, and a read. */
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

describeLocalMongo(
  'admin audit log routes without the scope service, recorded (#6402 Part 2)',
  () => {
    jest.setTimeout(120_000);
    const { step } = useActivityRoutes(
      'admin-activity-without-scope',
      baseMongoUri!,
      caller,
      world,
      { providers: [[AdminScopeService, null]] },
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
