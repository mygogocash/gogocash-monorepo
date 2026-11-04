import { isMyCashbackAdjudicationEnabled } from './mycashback-adjudication-enabled';

describe('isMyCashbackAdjudicationEnabled', () => {
  it('is off when the variable is unset', () => {
    expect(isMyCashbackAdjudicationEnabled({})).toBe(false);
  });

  it.each<[string, boolean]>([
    ['true', true],
    ['TRUE', false],
    [' true ', false],
    ['1', false],
    ['yes', false],
    ['false', false],
    ['', false],
  ])('reads MYCASHBACK_ADJUDICATION_ENABLED=%p as %p', (raw, expected) => {
    expect(
      isMyCashbackAdjudicationEnabled({ MYCASHBACK_ADJUDICATION_ENABLED: raw }),
    ).toBe(expected);
  });

  it('reads process.env at call time when no env is passed', () => {
    const previous = process.env.MYCASHBACK_ADJUDICATION_ENABLED;
    try {
      process.env.MYCASHBACK_ADJUDICATION_ENABLED = 'true';
      expect(isMyCashbackAdjudicationEnabled()).toBe(true);
      process.env.MYCASHBACK_ADJUDICATION_ENABLED = 'TRUE';
      expect(isMyCashbackAdjudicationEnabled()).toBe(false);
    } finally {
      if (previous === undefined)
        delete process.env.MYCASHBACK_ADJUDICATION_ENABLED;
      else process.env.MYCASHBACK_ADJUDICATION_ENABLED = previous;
    }
  });
});
