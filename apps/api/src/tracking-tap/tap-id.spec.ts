import { Types } from 'mongoose';

import {
  TAP_ID_AFF_SUB_PARAM,
  TAP_ID_PREFIX,
  formatTapIdForLink,
  parseTapIdFromAffSub3,
  stampTapIdInResult,
  stampTapIdOnTrackingUrl,
} from './tap-id';

const HEX = '507f1f77bcf86cd799439011';

describe('tap-id (#3109 B1)', () => {
  it('formats as t_<24-hex>, never bare hex', () => {
    expect(formatTapIdForLink(HEX)).toBe(`${TAP_ID_PREFIX}${HEX}`);
    expect(formatTapIdForLink(new Types.ObjectId(HEX))).toBe(
      `${TAP_ID_PREFIX}${HEX}`,
    );
    expect(formatTapIdForLink(HEX)).not.toMatch(/^[0-9a-fA-F]{24}$/);
  });

  it('rejects a non-ObjectId so a bad stamp cannot reach Involve', () => {
    expect(() => formatTapIdForLink('not-an-id')).toThrow(/24-character/);
  });

  it('parses only the t_ token from aff_sub3', () => {
    expect(parseTapIdFromAffSub3(`t_${HEX}`)?.toHexString()).toBe(HEX);
    expect(parseTapIdFromAffSub3(HEX)).toBeUndefined();
    expect(parseTapIdFromAffSub3('t_not-hex')).toBeUndefined();
    expect(parseTapIdFromAffSub3('clk_sponsor')).toBeUndefined();
    expect(parseTapIdFromAffSub3(undefined)).toBeUndefined();
  });

  it('stamps aff_sub3 without touching aff_sub or aff_sub2', () => {
    const base =
      `https://invl.me/click?aff_sub=user_id%3A${HEX}` +
      `&aff_sub2=${HEX}&foo=1`;
    const stamped = stampTapIdOnTrackingUrl(base, HEX);
    const url = new URL(stamped);
    expect(url.searchParams.get('aff_sub')).toBe(`user_id:${HEX}`);
    expect(url.searchParams.get('aff_sub2')).toBe(HEX);
    expect(url.searchParams.get(TAP_ID_AFF_SUB_PARAM)).toBe(`t_${HEX}`);
    expect(url.searchParams.get('foo')).toBe('1');
  });

  it('replaces a previous aff_sub3 on a reused saved link', () => {
    const first = stampTapIdOnTrackingUrl('https://invl.me/x', HEX);
    const nextId = '507f1f77bcf86cd799439099';
    const second = stampTapIdOnTrackingUrl(first, nextId);
    expect(new URL(second).searchParams.get('aff_sub3')).toBe(`t_${nextId}`);
  });

  it('stamps string and { deeplink } mint answers', () => {
    expect(
      stampTapIdInResult('https://invl.me/a', new Types.ObjectId(HEX)),
    ).toContain(`aff_sub3=t_${HEX}`);
    const row = stampTapIdInResult(
      { deeplink: 'https://invl.me/b', offer_id: 1 },
      new Types.ObjectId(HEX),
    );
    expect(row.deeplink).toContain(`aff_sub3=t_${HEX}`);
    expect(row.offer_id).toBe(1);
  });
});
