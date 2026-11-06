import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { ReplaceAppOpenPopupsDto } from './app-open-popup.dto';

// Uses the EXACT global pipe config from main.ts so a rule that only passes
// under looser options cannot pretend to be boundary validation.
const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const metadata = {
  type: 'body' as const,
  metatype: ReplaceAppOpenPopupsDto,
};

function validItem(overrides: Record<string, unknown> = {}) {
  return {
    imageDesktop: 'https://cdn.gogocash.co/app-open-popups/a-desktop.webp',
    imageMobile: 'https://cdn.gogocash.co/app-open-popups/a-mobile.webp',
    link: '',
    duration: '5',
    startDate: '',
    endForever: true,
    endDate: '',
    enabled: true,
    platforms: ['web', 'ios', 'android'],
    ...overrides,
  };
}

async function transform(body: unknown) {
  return pipe.transform(body, metadata);
}

/**
 * Asserts a 400 AND that it is the 400 we meant. `BadRequestException.message`
 * is the generic 'Bad Request Exception'; the per-field constraint strings are
 * in the response payload, so match there or the test proves nothing.
 */
async function expectRejected(body: unknown, matching: RegExp) {
  let thrown: unknown;
  try {
    await transform(body);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(BadRequestException);
  const payload = (thrown as BadRequestException).getResponse();
  expect(JSON.stringify(payload)).toMatch(matching);
}

describe('ReplaceAppOpenPopupsDto boundary validation', () => {
  it('accepts an empty set (clearing every popup)', async () => {
    const result = (await transform({ popups: [] })) as ReplaceAppOpenPopupsDto;
    expect(result.popups).toEqual([]);
  });

  it('accepts a full three-popup set', async () => {
    const result = (await transform({
      popups: [validItem(), validItem(), validItem()],
    })) as ReplaceAppOpenPopupsDto;
    expect(result.popups).toHaveLength(3);
  });

  it('rejects a fourth popup', async () => {
    await expectRejected(
      { popups: [validItem(), validItem(), validItem(), validItem()] },
      /at most 3/i,
    );
  });

  it('rejects a duration outside the enum', async () => {
    await expectRejected(
      { popups: [validItem({ duration: '10' })] },
      /duration/i,
    );
  });

  it('rejects a non-YYYY-MM-DD start date', async () => {
    await expectRejected(
      { popups: [validItem({ startDate: '26/07/2026' })] },
      /startDate/i,
    );
  });

  it('rejects a date that does not exist on the calendar', async () => {
    // 2026 is not a leap year and February never has 31 days. Date.UTC would
    // silently roll both forward, shifting a campaign window without erroring.
    await expectRejected(
      { popups: [validItem({ startDate: '2026-02-31' })] },
      /startDate/i,
    );
    await expectRejected(
      { popups: [validItem({ startDate: '2026-02-29' })] },
      /startDate/i,
    );
  });

  it('accepts a real leap day', async () => {
    await expect(
      transform({ popups: [validItem({ startDate: '2028-02-29' })] }),
    ).resolves.toBeDefined();
  });

  it('requires endDate when endForever is false', async () => {
    await expectRejected(
      { popups: [validItem({ endForever: false, endDate: '' })] },
      /endDate/i,
    );
  });

  it('rejects endDate before startDate when endForever is false', async () => {
    await expectRejected(
      {
        popups: [
          validItem({
            startDate: '2026-07-10',
            endForever: false,
            endDate: '2026-07-09',
          }),
        ],
      },
      /endDate/i,
    );
  });

  it('accepts a single-day window (endDate === startDate)', async () => {
    await expect(
      transform({
        popups: [
          validItem({
            startDate: '2026-07-10',
            endForever: false,
            endDate: '2026-07-10',
          }),
        ],
      }),
    ).resolves.toBeDefined();
  });

  it('ignores endDate ordering when endForever is true', async () => {
    await expect(
      transform({
        popups: [
          validItem({
            startDate: '2026-07-10',
            endForever: true,
            endDate: '2020-01-01',
          }),
        ],
      }),
    ).resolves.toBeDefined();
  });

  it('accepts an empty link (not clickable)', async () => {
    await expect(
      transform({ popups: [validItem({ link: '' })] }),
    ).resolves.toBeDefined();
  });

  it('accepts an absolute https link', async () => {
    await expect(
      transform({
        popups: [validItem({ link: 'https://app.gogocash.co/quest' })],
      }),
    ).resolves.toBeDefined();
  });

  it('rejects a relative link', async () => {
    await expectRejected({ popups: [validItem({ link: '/quest' })] }, /link/i);
  });

  it('rejects a javascript: link', async () => {
    // Would otherwise be handed straight to the app/webview as a destination.
    await expectRejected(
      { popups: [validItem({ link: 'javascript:alert(1)' })] },
      /link/i,
    );
  });

  it('rejects a relative image ref', async () => {
    await expectRejected(
      { popups: [validItem({ imageDesktop: '/uploads/a.png' })] },
      /imageDesktop/i,
    );
  });

  it('rejects duplicate popup ids', async () => {
    await expectRejected(
      {
        popups: [validItem({ id: 'dupe' }), validItem({ id: 'dupe' })],
      },
      /unique/i,
    );
  });

  it('rejects an id with unsafe characters', async () => {
    await expectRejected(
      { popups: [validItem({ id: '../../etc/passwd' })] },
      /id/i,
    );
  });

  it('rejects an unknown property on a popup', async () => {
    await expectRejected({ popups: [validItem({ sneaky: true })] }, /sneaky/i);
  });

  it('rejects a non-boolean enabled', async () => {
    await expectRejected(
      { popups: [validItem({ enabled: 'yes' })] },
      /enabled/i,
    );
  });

  it('rejects enabled without desktop or mobile artwork', async () => {
    await expectRejected(
      {
        popups: [
          validItem({
            imageDesktop: '',
            imageMobile: '',
            enabled: true,
          }),
        ],
      },
      /artwork/i,
    );
  });

  it('accepts disabled without artwork (draft / clear)', async () => {
    await expect(
      transform({
        popups: [
          validItem({
            imageDesktop: '',
            imageMobile: '',
            enabled: false,
          }),
        ],
      }),
    ).resolves.toBeDefined();
  });

  describe('platforms (#5117)', () => {
    it('accepts a single platform, for example a web-only campaign', async () => {
      const result = (await transform({
        popups: [validItem({ platforms: ['web'] })],
      })) as ReplaceAppOpenPopupsDto;
      expect(result.popups[0].platforms).toEqual(['web']);
    });

    it('rejects a popup with no platforms field, so a stale form cannot widen a web-only popup to every platform', async () => {
      const item: Record<string, unknown> = validItem();
      delete item.platforms;
      await expectRejected({ popups: [item] }, /platforms/);
    });

    it('rejects an unknown platform', async () => {
      await expectRejected(
        { popups: [validItem({ platforms: ['web', 'desktop'] })] },
        /platforms must contain only web, ios, android/,
      );
    });

    it('rejects a platform in the wrong case', async () => {
      await expectRejected(
        { popups: [validItem({ platforms: ['iOS'] })] },
        /platforms must contain only web, ios, android/,
      );
    });

    it('rejects an empty list (switch the popup off instead)', async () => {
      await expectRejected(
        { popups: [validItem({ platforms: [] })] },
        /platforms must list at least one of web, ios, android/,
      );
    });

    it('rejects the same platform twice', async () => {
      await expectRejected(
        { popups: [validItem({ platforms: ['ios', 'ios'] })] },
        /platforms must not repeat a platform/,
      );
    });

    it('rejects a platforms value that is not a list', async () => {
      await expectRejected(
        { popups: [validItem({ platforms: 'web' })] },
        /platforms/,
      );
    });
  });

  it('rejects a client-supplied order field', async () => {
    // `order` is server-derived from array position; accepting it would give
    // two competing sources of truth for display sequence.
    await expectRejected({ popups: [validItem({ order: 2 })] }, /order/i);
  });
});
