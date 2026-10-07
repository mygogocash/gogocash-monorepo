import { Types } from 'mongoose';

import {
  TAP_ID_PARAM,
  TAP_ID_PREFIX,
  formatTapId,
  parseTapId,
  withTapSubId,
} from './tap-id';

const HEX = '507f1f77bcf86cd799439011';

describe('tap-id (#3109 B1)', () => {
  it('formats a Mongo ObjectId as t_<24hex>', () => {
    expect(formatTapId(new Types.ObjectId(HEX))).toBe(`${TAP_ID_PREFIX}${HEX}`);
    expect(formatTapId(HEX.toUpperCase())).toBe(`${TAP_ID_PREFIX}${HEX}`);
  });

  it('rejects a bare non-ObjectId', () => {
    expect(() => formatTapId('not-an-id')).toThrow(/24-hex/);
  });

  it('parses only the secured t_ form — never a bare ObjectId', () => {
    expect(parseTapId(`t_${HEX}`)).toBe(HEX);
    expect(parseTapId(`T_${HEX.toUpperCase()}`)).toBe(HEX);
    expect(parseTapId(HEX)).toBeUndefined();
    expect(parseTapId('activation-receipt')).toBeUndefined();
    expect(parseTapId('')).toBeUndefined();
    expect(parseTapId(null)).toBeUndefined();
  });

  it('stamps aff_sub3 without touching aff_sub or aff_sub2', () => {
    const stamped = withTapSubId(
      `https://track.example/out?aff_sub=user_id%3A${HEX}&aff_sub2=${HEX}`,
      HEX,
    );
    const url = new URL(stamped);
    expect(url.searchParams.get('aff_sub')).toBe(`user_id:${HEX}`);
    expect(url.searchParams.get('aff_sub2')).toBe(HEX);
    expect(url.searchParams.get(TAP_ID_PARAM)).toBe(`t_${HEX}`);
    expect(url.searchParams.getAll(TAP_ID_PARAM)).toHaveLength(1);
  });

  it('replaces a prior aff_sub3 rather than duplicating', () => {
    const other = 'aaaaaaaaaaaaaaaaaaaaaaaa';
    const stamped = withTapSubId(
      `https://track.example/out?aff_sub3=t_${other}`,
      HEX,
    );
    expect(new URL(stamped).searchParams.getAll('aff_sub3')).toEqual([
      `t_${HEX}`,
    ]);
  });
});
