import {
  maskPublicDisplayName,
  publicLeaderboardName,
} from './public-display-name';

describe('publicLeaderboardName', () => {
  const memberId = '66f1c2a9e4b0a1b2c3d4e5f6';

  it('given a member with a username > then sends the masked username', () => {
    expect(publicLeaderboardName('Lay Lai', memberId)).toBe('Lay...Lai');
  });

  it('given a member with no username > then sends a masked GoGo- handle instead of an empty name', () => {
    const name = publicLeaderboardName('', memberId);
    expect(name).toMatch(/^GoG\.\.\.[0-9a-f]{3}$/);
  });

  it('given the same member twice > then the handle is the same, so a row keeps its name between polls', () => {
    expect(publicLeaderboardName(undefined, memberId)).toBe(
      publicLeaderboardName('   ', memberId),
    );
  });

  it('given different members without usernames > then their handles differ', () => {
    const names = new Set(
      [
        '66f1c2a9e4b0a1b2c3d4e5f6',
        '66f1c2a9e4b0a1b2c3d4e5f7',
        '6700aa11bb22cc33dd44ee55',
      ].map((id) => publicLeaderboardName('', id)),
    );
    expect(names.size).toBe(3);
  });

  it('given a no-username member > then no part of the member id appears in the name', () => {
    const name = publicLeaderboardName('', memberId);
    const visible = name.replace('GoG...', '');
    expect(memberId.endsWith(visible)).toBe(false);
    expect(name).not.toContain(memberId.slice(-3));
  });

  it('given an ObjectId-like value > then it derives the same handle as its hex string', () => {
    const objectIdLike = { toString: () => memberId };
    expect(publicLeaderboardName('', objectIdLike)).toBe(
      publicLeaderboardName('', memberId),
    );
  });

  it('given neither a username nor a member id > then returns an empty string', () => {
    expect(publicLeaderboardName('', undefined)).toBe('');
    expect(publicLeaderboardName(null, null)).toBe('');
  });

  it('given a handle > then the app re-applying its masking rule changes nothing', () => {
    const name = publicLeaderboardName('', memberId);
    expect(maskPublicDisplayName(name)).toBe(name);
  });
});

describe('maskPublicDisplayName', () => {
  it('given a name shorter than three characters > then sends it as is, which the app has always shown in full', () => {
    // The app's own rule turns "ab" into "ab...ab". Sending "ab...ab" instead would make it
    // re-mask that into "ab.....ab"; sending "ab" keeps every app build showing what it showed.
    expect(maskPublicDisplayName('ab')).toBe('ab');
    expect(maskPublicDisplayName(' x ')).toBe('x');
  });

  it('given a name of 11 characters or fewer > then keeps the first and last three around "..."', () => {
    expect(maskPublicDisplayName('Lay Lai')).toBe('Lay...Lai');
  });

  it('given a longer name > then keeps the first and last six around "..."', () => {
    expect(maskPublicDisplayName('Alexandria Ocasio')).toBe('Alexan...Ocasio');
  });

  it('given surrounding whitespace > then masks the trimmed name', () => {
    expect(maskPublicDisplayName('  Lay Lai  ')).toBe('Lay...Lai');
  });

  it('given an empty, blank or missing name > then returns an empty string', () => {
    expect(maskPublicDisplayName('')).toBe('');
    expect(maskPublicDisplayName('   ')).toBe('');
    expect(maskPublicDisplayName(undefined)).toBe('');
    expect(maskPublicDisplayName(null)).toBe('');
  });

  it('given an already masked name > then masking it again changes nothing, so the app can re-apply its own rule', () => {
    for (const name of [
      'Lay Lai',
      'Alexandria Ocasio',
      'Ann',
      'จารุวรรณ วนันท์',
    ]) {
      const once = maskPublicDisplayName(name);
      expect(maskPublicDisplayName(once)).toBe(once);
    }
  });
});
