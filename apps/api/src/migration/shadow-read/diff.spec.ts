import { describeShadowReadMode, readShadowReadMode } from './config';
import { compareShadowResponses } from './diff';

describe('shadow reads', () => {
  it('is off unless DB_SHADOW is exactly postgres', () => {
    expect(readShadowReadMode({}).enabled).toBe(false);
    expect(readShadowReadMode({ DB_SHADOW: 'mongo' }).enabled).toBe(false);
    expect(readShadowReadMode({ DB_SHADOW: 'postgres' }).enabled).toBe(true);
    expect(describeShadowReadMode({})).toContain('mode=off');
    expect(describeShadowReadMode({ DB_SHADOW: 'postgres' })).toContain(
      'mode=on',
    );
  });

  it('reports lag instead of content diffs when the shadow barrier is behind', () => {
    const diffs = compareShadowResponses({
      op: 'GET /offers',
      primary: { a: 1 },
      shadow: { a: 2 },
      lagMs: 10_000,
      maxLagMs: 5_000,
    });
    expect(diffs).toEqual([
      {
        op: 'GET /offers',
        path: '',
        kind: 'lag',
        aType: 'primary',
        bType: 'shadow',
      },
    ]);
  });

  it('is order-sensitive and value-free on content diffs', () => {
    const diffs = compareShadowResponses({
      op: 'GET /wallet',
      primary: { balance: 1, currency: 'THB' },
      shadow: { currency: 'THB', balance: 1 },
      lagMs: 0,
      maxLagMs: 5_000,
    });
    expect(diffs.some((d) => d.kind === 'order')).toBe(true);
    expect(JSON.stringify(diffs)).not.toMatch(/THB/);
  });

  it('drops waived paths', () => {
    const diffs = compareShadowResponses({
      op: 'GET /x',
      primary: { id: 'a', updatedAt: 1 },
      shadow: { id: 'a', updatedAt: 2 },
      lagMs: 0,
      maxLagMs: 5_000,
      waivedPaths: new Set(['updatedAt']),
    });
    expect(diffs).toEqual([]);
  });
});
