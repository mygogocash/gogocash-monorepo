import { Types } from 'mongoose';

import {
  buildPartnerActionOutboxDoc,
  matchesPartnerActionSourceEventId,
  partnerActionSourceEventId,
} from './partner-outbox-emit';
import type { PartnerAction } from './partner-program.contract';

const USER_ID = new Types.ObjectId('507f1f77bcf86cd799439011');

const SIGNUP_ACTION: PartnerAction = {
  action_key: 'signup',
  verification_mode: 'first_party',
  rank_bearing: false,
  value_kind: 'count',
  settlement_hold_hours: 0,
  per_user_cap: 1,
  enabled: true,
};

describe('partnerActionSourceEventId', () => {
  it('given partner key + event id > then omits config_revision so receipt and outbox share one fence', () => {
    // Receipt uniqueness is (partner_key, event_id). Folding config_revision
    // into source_event_id lets an admin edit (bumping revision) mint a
    // second outbox for the same partner event after outbox-then-receipt
    // crash recovery — double points.
    expect(partnerActionSourceEventId('minipay', 'evt-1')).toBe(
      'partner:minipay:evt-1',
    );
  });
});

describe('matchesPartnerActionSourceEventId', () => {
  it('given stable id > then matches', () => {
    expect(
      matchesPartnerActionSourceEventId(
        'partner:minipay:evt-1',
        'minipay',
        'evt-1',
      ),
    ).toBe(true);
  });

  it('given legacy :vN suffix > then matches so in-flight orphans still dedupe', () => {
    expect(
      matchesPartnerActionSourceEventId(
        'partner:minipay:evt-1:v3',
        'minipay',
        'evt-1',
      ),
    ).toBe(true);
    expect(
      matchesPartnerActionSourceEventId(
        'partner:minipay:evt-1:v99',
        'minipay',
        'evt-1',
      ),
    ).toBe(true);
  });

  it('given a different event id > then does not match', () => {
    expect(
      matchesPartnerActionSourceEventId(
        'partner:minipay:evt-2:v3',
        'minipay',
        'evt-1',
      ),
    ).toBe(false);
  });
});

describe('buildPartnerActionOutboxDoc > source_event_id', () => {
  it('given any configRevision > then source_event_id stays partner:key:event (no :vN)', () => {
    const doc = buildPartnerActionOutboxDoc({
      partnerKey: 'MiniPay',
      action: SIGNUP_ACTION,
      eventId: 'evt-stable',
      userId: USER_ID,
      configRevision: 7,
      occurredAt: new Date('2026-07-31T00:00:00.000Z'),
      amountMinor: null,
      txHash: null,
      logIndex: null,
      chainId: null,
    });

    expect(doc.source_type).toBe('partner_action');
    expect(doc.source_event_id).toBe('partner:minipay:evt-stable');
    expect(doc.source_event_id).not.toContain(':v');
    expect(doc.payload.config_revision).toBe(7);
  });
});
