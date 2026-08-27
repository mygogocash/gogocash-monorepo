import {
  isAllowedLineChannel,
  resolveLineChannelAllowlist,
} from './line-channel-allowlist';

describe('resolveLineChannelAllowlist', () => {
  it('keeps the mini-app channel when native is unset', () => {
    expect(
      resolveLineChannelAllowlist({ LINE_CHANNEL_ID: '2008237918' }),
    ).toEqual(['2008237918']);
  });

  it('accepts mini-app and native Android LINE Login together', () => {
    expect(
      resolveLineChannelAllowlist({
        LINE_CHANNEL_ID: '2008237918',
        LINE_NATIVE_CHANNEL_ID: '2009098578',
      }),
    ).toEqual(['2008237918', '2009098578']);
  });

  it('trims blanks and de-duplicates', () => {
    expect(
      resolveLineChannelAllowlist({
        LINE_CHANNEL_ID: ' 2008237918 ',
        LINE_NATIVE_CHANNEL_ID: '2008237918',
      }),
    ).toEqual(['2008237918']);
  });

  it('is empty when nothing is configured', () => {
    expect(resolveLineChannelAllowlist({})).toEqual([]);
    expect(
      resolveLineChannelAllowlist({
        LINE_CHANNEL_ID: '  ',
        LINE_NATIVE_CHANNEL_ID: '',
      }),
    ).toEqual([]);
  });
});

describe('isAllowedLineChannel', () => {
  const allowed = ['2008237918', '2009098578'];

  it('allows a mini-app token', () => {
    expect(isAllowedLineChannel('2008237918', allowed)).toBe(true);
  });

  it('allows a native LINE Login token', () => {
    expect(isAllowedLineChannel('2009098578', allowed)).toBe(true);
  });

  it('refuses another channel', () => {
    expect(isAllowedLineChannel('attacker-channel', allowed)).toBe(false);
    expect(isAllowedLineChannel(undefined, allowed)).toBe(false);
    expect(isAllowedLineChannel(2009098578, allowed)).toBe(false);
  });
});
