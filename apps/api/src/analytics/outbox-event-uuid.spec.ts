import { Types } from 'mongoose';
import { outboxEventUuid } from './outbox-event-uuid';

const RFC_4122_V5_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('outboxEventUuid (#6638)', () => {
  it('produces the exact same RFC 4122 UUID for the same row across retries', () => {
    const row = {
      _id: new Types.ObjectId('507f1f77bcf86cd799439011'),
      source_type: 'withdraw',
      source_event_id: 'wd-123',
    };

    const first = outboxEventUuid(row);
    const second = outboxEventUuid({
      ...row,
      _id: new Types.ObjectId('507f1f77bcf86cd799439011'),
    });

    expect(first).toBe(second);
    expect(first).toMatch(RFC_4122_V5_RE);
  });

  it('produces distinct UUIDs for different source_event_ids or source_types', () => {
    const a = outboxEventUuid({
      _id: new Types.ObjectId('507f1f77bcf86cd799439011'),
      source_type: 'withdraw',
      source_event_id: 'evt-1',
    });
    const b = outboxEventUuid({
      _id: new Types.ObjectId('507f1f77bcf86cd799439011'),
      source_type: 'withdraw',
      source_event_id: 'evt-2',
    });
    const c = outboxEventUuid({
      _id: new Types.ObjectId('507f1f77bcf86cd799439011'),
      source_type: 'conversion',
      source_event_id: 'evt-1',
    });

    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
    expect(b).not.toBe(c);
  });

  it('falls back to _id when source_event_id is absent or empty', () => {
    const a = outboxEventUuid({
      _id: new Types.ObjectId('507f1f77bcf86cd799439011'),
      source_type: 'withdraw',
      source_event_id: '',
    });
    const b = outboxEventUuid({
      _id: new Types.ObjectId('507f1f77bcf86cd799439012'),
    });

    expect(a).toMatch(RFC_4122_V5_RE);
    expect(b).toMatch(RFC_4122_V5_RE);
    expect(a).not.toBe(b);
  });
});
