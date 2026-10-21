import { Types } from 'mongoose';

import {
  TAP_ID_PARAM,
  TRACKING_TAP_ID_SLOT_ENABLED_ENV,
  formatTapId,
  isTapIdSlotEnabled,
  parseTapId,
  tapIdSlotApplies,
  withTapSubId,
} from './tap-id';

const HEX = '507f1f77bcf86cd799439011';

describe('tap ID slot (#3109 B1)', () => {
  it('formats a tap row id as t_<24 hex>, never a bare ObjectId', () => {
    expect(formatTapId(new Types.ObjectId(HEX))).toBe(`t_${HEX}`);
    expect(formatTapId(HEX.toUpperCase())).toBe(`t_${HEX}`);
    expect(() => formatTapId('not-an-id')).toThrow(/24-hex/);
  });

  it('reads back only the t_ form: a bare ObjectId or a receipt is not a tap ID', () => {
    expect(parseTapId(`t_${HEX}`)).toBe(HEX);
    expect(parseTapId(` T_${HEX.toUpperCase()} `)).toBe(HEX);
    expect(parseTapId(HEX)).toBeUndefined();
    expect(parseTapId(`t_${HEX}0`)).toBeUndefined();
    expect(parseTapId(`x_${HEX}`)).toBeUndefined();
    expect(parseTapId('user_id:abc')).toBeUndefined();
    expect(parseTapId('')).toBeUndefined();
    expect(parseTapId(undefined)).toBeUndefined();
    expect(parseTapId(42)).toBeUndefined();
  });

  it('appends aff_sub3 and leaves the member tag, the receipt and every other byte as they were', () => {
    const link = `https://invl.me/out?aff_sub=user_id%3A${HEX}&aff_sub2=${HEX}&url=https%3A%2F%2Fshop.example%2Fp%3Fa%3D1`;
    const stamped = withTapSubId(link, HEX);
    expect(stamped).toBe(`${link}&${TAP_ID_PARAM}=t_${HEX}`);
    const url = new URL(stamped);
    expect(url.searchParams.get('aff_sub')).toBe(`user_id:${HEX}`);
    expect(url.searchParams.get('aff_sub2')).toBe(HEX);
    expect(url.searchParams.getAll(TAP_ID_PARAM)).toEqual([`t_${HEX}`]);
  });

  it('adds a query to a bare short link and keeps a fragment last', () => {
    expect(withTapSubId('https://invl.me/abc', HEX)).toBe(
      `https://invl.me/abc?aff_sub3=t_${HEX}`,
    );
    expect(withTapSubId('https://invl.me/abc?x=1#top', HEX)).toBe(
      `https://invl.me/abc?x=1&aff_sub3=t_${HEX}#top`,
    );
  });

  it('replaces an existing aff_sub3 so the link carries exactly one', () => {
    const other = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    const stamped = withTapSubId(
      `https://invl.me/out?aff_sub3=t_${other}&aff_sub3=x`,
      HEX,
    );
    expect(new URL(stamped).searchParams.getAll('aff_sub3')).toEqual([
      `t_${HEX}`,
    ]);
  });

  it('never stamps a value that is not an absolute URL', () => {
    expect(withTapSubId('', HEX)).toBe('');
    expect(withTapSubId('/relative/path', HEX)).toBe('/relative/path');
  });

  it('is off unless the switch is exactly 1, and only for aff_sub partners', () => {
    const on = { [TRACKING_TAP_ID_SLOT_ENABLED_ENV]: '1' };
    expect(isTapIdSlotEnabled({})).toBe(false);
    for (const value of ['0', 'true', ' 1 ', 'yes']) {
      expect(
        isTapIdSlotEnabled({ [TRACKING_TAP_ID_SLOT_ENABLED_ENV]: value }),
      ).toBe(false);
    }
    expect(isTapIdSlotEnabled(on)).toBe(true);
    expect(tapIdSlotApplies('involve', on)).toBe(true);
    expect(tapIdSlotApplies('manual', on)).toBe(true);
    expect(tapIdSlotApplies('optimise', on)).toBe(false);
    expect(tapIdSlotApplies('accesstrade', on)).toBe(false);
    expect(tapIdSlotApplies('impact', on)).toBe(false);
    expect(tapIdSlotApplies(undefined, on)).toBe(false);
    expect(tapIdSlotApplies('involve', {})).toBe(false);
  });
});
