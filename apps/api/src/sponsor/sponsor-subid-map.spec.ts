import {
  DEFAULT_SPONSOR_SUBID_MAPS,
  looksLikeUserIdToken,
  overlayClickId,
  resolveSubidMap,
  SubidOverlayError,
} from './sponsor-subid-map';

describe('sponsor-subid-map', () => {
  it('resolves Tee-fill TBD defaults for all four networks', () => {
    expect(resolveSubidMap('involve')?.click_id_param).toBe('aff_sub2');
    expect(resolveSubidMap('optimise')?.click_id_param).toBe('click_id');
    expect(resolveSubidMap('accesstrade')?.click_id_param).toBe('subIds');
    expect(resolveSubidMap('impact')?.click_id_param).toBe('subId2');
    expect(resolveSubidMap('manual')).toBeNull();
  });

  it('overlayClickId writes click_id into the mapped param', () => {
    const url = overlayClickId(
      'https://track.example/out?aff_sub1=user_id:abc&aff_sub2=',
      DEFAULT_SPONSOR_SUBID_MAPS.involve,
      'clk_test',
    );
    const parsed = new URL(url);
    expect(parsed.searchParams.get('aff_sub2')).toBe('clk_test');
    expect(parsed.searchParams.get('aff_sub1')).toBe('user_id:abc');
  });

  it('overlayClickId refuses when target slot already looks like user_id:', () => {
    expect(() =>
      overlayClickId(
        'https://track.example/out?aff_sub2=user_id:deadbeef',
        DEFAULT_SPONSOR_SUBID_MAPS.involve,
        'clk_new',
      ),
    ).toThrow(SubidOverlayError);
  });

  it('optimise never needs to touch uid — overlay only sets click_id', () => {
    const url = overlayClickId(
      'https://opt.example/c?uid=user_id:abc123',
      DEFAULT_SPONSOR_SUBID_MAPS.optimise,
      'clk_opt',
    );
    const parsed = new URL(url);
    expect(parsed.searchParams.get('uid')).toBe('user_id:abc123');
    expect(parsed.searchParams.get('click_id')).toBe('clk_opt');
  });

  it('looksLikeUserIdToken matches mint identity shape', () => {
    expect(looksLikeUserIdToken('user_id:abcdef')).toBe(true);
    expect(looksLikeUserIdToken('clk_only')).toBe(false);
  });

  it('overlayClickId refuses when click_id_param is in protected_params', () => {
    expect(() =>
      overlayClickId(
        'https://track.example/out?aff_sub1=user_id:abc',
        {
          ...DEFAULT_SPONSOR_SUBID_MAPS.involve,
          click_id_param: 'aff_sub1',
        },
        'clk_bad',
      ),
    ).toThrow(SubidOverlayError);
  });
});
