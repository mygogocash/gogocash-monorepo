import { ADMIN_V2_ACTIVITY_VIA } from '@gogocash/contracts';

import { ADMIN_READ_EVENT_RETENTION_DAYS } from '../admin-activity-read';
import { AdminActivityEventSchema } from './admin-activity-event.schema';

type IndexDefinition = [Record<string, unknown>, Record<string, unknown>];

const indexes = () =>
  AdminActivityEventSchema.indexes() as unknown as IndexDefinition[];

describe('AdminActivityEventSchema > read-event retention', () => {
  it('declares a TTL index on expire_at so read rows can die without touching mutations', () => {
    const ttl = indexes().find(
      ([, options]) => options?.expireAfterSeconds !== undefined,
    );
    expect(ttl).toBeDefined();
    expect(ttl![0]).toEqual({ expire_at: 1 });
    expect(ttl![1].expireAfterSeconds).toBe(0);
    expect(ttl![1].name).toBe('ttl_admin_activity_read_event');
    expect(ttl![1].sparse).toBe(true);
  });

  it('keeps read retention at one year — long enough for a missed quarterly review', () => {
    // 90 days is the GoGoTrack detection window and is too short for "we found
    // a misbehaving admin after the quarter closed". Raising past 365 needs a
    // new justification here, same pattern as detection TTL.
    expect(ADMIN_READ_EVENT_RETENTION_DAYS).toBeGreaterThanOrEqual(90);
    expect(ADMIN_READ_EVENT_RETENTION_DAYS).toBe(365);
  });
});

describe('AdminActivityEventSchema > via (#5706 S17)', () => {
  it('stores via as an optional string that only takes webmcp', () => {
    const path = AdminActivityEventSchema.path('via') as unknown as
      | { instance: string; isRequired?: boolean; enumValues?: string[] }
      | undefined;

    expect(path).toBeDefined();
    expect(path!.instance).toBe('String');
    expect(path!.isRequired).toBeFalsy();
    expect(path!.enumValues).toEqual([...ADMIN_V2_ACTIVITY_VIA]);
    expect(path!.enumValues).toEqual(['webmcp']);
  });

  it('adds no index for via: no read filters on it', () => {
    for (const [fields] of indexes()) {
      expect(Object.keys(fields)).not.toContain('via');
    }
  });
});
