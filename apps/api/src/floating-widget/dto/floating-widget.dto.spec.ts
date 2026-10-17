import 'reflect-metadata';
import { BadRequestException, ValidationPipe } from '@nestjs/common';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import {
  FloatingWidgetMediaQueryDto,
  FloatingWidgetQueryDto,
  ReplaceFloatingWidgetSetDto,
} from './floating-widget.dto';

// The EXACT global pipe config from main.ts, so a rule that only passes under
// looser options cannot pretend to be boundary validation.
const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);

function widget(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    priority: 10,
    label: 'Daily quest',
    imageStaticUrl: 'https://media.gogocash.co/floating-widget/a.webp',
    imageAnimatedUrl: null,
    motion: 'bob',
    link: { kind: 'app', destination: 'quest' },
    startsAt: '2026-09-28T00:00:00+07:00',
    endsAt: '2026-09-29T00:00:00+07:00',
    ...overrides,
  };
}

async function body(value: unknown) {
  return pipe.transform(value, {
    type: 'body',
    metatype: ReplaceFloatingWidgetSetDto,
  });
}

async function expectRejected(
  run: () => Promise<unknown>,
  matching: RegExp,
): Promise<void> {
  let thrown: unknown;
  try {
    await run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(BadRequestException);
  expect(JSON.stringify((thrown as BadRequestException).getResponse())).toMatch(
    matching,
  );
}

describe('ReplaceFloatingWidgetSetDto', () => {
  it('accepts optional appearance and null reset but rejects unsupported geometry and extra keys', async () => {
    const appearance = {
      size: 48,
      shape: 'rounded-square',
      corner: 'bottom-left',
    };
    await expect(
      body({ widgets: [widget({ appearance })] }),
    ).resolves.toMatchObject({ widgets: [{ appearance }] });
    await expect(
      body({ widgets: [widget({ appearance: null })] }),
    ).resolves.toMatchObject({ widgets: [{ appearance: null }] });
    for (const invalid of [
      { ...appearance, size: 49 },
      { ...appearance, css: 'position:fixed' },
      { ...appearance, corner: null },
      'large',
    ]) {
      await expectRejected(
        () => body({ widgets: [widget({ appearance: invalid })] }),
        /appearance/,
      );
    }
  });
  it('accepts an empty set (clears the market) and a full set of three', async () => {
    await expect(body({ widgets: [] })).resolves.toMatchObject({
      widgets: [],
    });
    const full = (await body({
      widgets: [
        widget({ widgetId: 'fw-1' }),
        widget({
          widgetId: 'fw-2',
          link: { kind: 'external', url: 'https://www.gogocash.co/promo' },
          imageAnimatedUrl: 'https://media.gogocash.co/floating-widget/a.gif',
        }),
        widget(),
      ],
    })) as ReplaceFloatingWidgetSetDto;
    expect(full.widgets).toHaveLength(3);
  });

  it('400s a fourth widget', async () => {
    await expectRejected(
      () => body({ widgets: [widget(), widget(), widget(), widget()] }),
      /at most 3/,
    );
  });

  it('400s a missing or non-array widgets field', async () => {
    await expectRejected(() => body({}), /widgets/);
    await expectRejected(() => body({ widgets: 'x' }), /widgets/);
  });

  it('400s unknown top-level and per-widget keys (allowlist)', async () => {
    await expectRejected(
      () => body({ widgets: [], market: 'VN' }),
      /market should not exist/,
    );
    await expectRejected(
      () => body({ widgets: [widget({ order: 1 })] }),
      /order should not exist/,
    );
  });

  it('bounds each field', async () => {
    await expectRejected(
      () => body({ widgets: [widget({ widgetId: '../etc' })] }),
      /widgetId/,
    );
    await expectRejected(
      () => body({ widgets: [widget({ enabled: 'true' })] }),
      /enabled/,
    );
    await expectRejected(
      () => body({ widgets: [widget({ priority: 101 })] }),
      /priority/,
    );
    await expectRejected(
      () => body({ widgets: [widget({ priority: 1.5 })] }),
      /priority/,
    );
    await expectRejected(
      () => body({ widgets: [widget({ label: 'x'.repeat(41) })] }),
      /label/,
    );
    await expectRejected(
      () => body({ widgets: [widget({ label: '   ' })] }),
      /label/,
    );
    await expectRejected(
      () =>
        body({
          widgets: [
            widget({ imageStaticUrl: `https://a.test/${'x'.repeat(2048)}` }),
          ],
        }),
      /imageStaticUrl/,
    );
    await expectRejected(
      () => body({ widgets: [widget({ imageAnimatedUrl: 7 })] }),
      /imageAnimatedUrl/,
    );
    await expectRejected(
      () => body({ widgets: [widget({ motion: 'spin' })] }),
      /motion/,
    );
  });

  it('requires an explicit-offset ISO instant for the window', async () => {
    await expectRejected(
      () => body({ widgets: [widget({ startsAt: '2026-09-28 00:00' })] }),
      /startsAt/,
    );
    await expectRejected(
      () => body({ widgets: [widget({ endsAt: '2026-09-29T00:00:00' })] }),
      /endsAt/,
    );
    await expectRejected(
      () => body({ widgets: [widget({ endsAt: '2026-02-30T00:00:00Z' })] }),
      /endsAt/,
    );
  });

  it('requires the link to be exactly {kind:"app", destination} or {kind:"external", url}', async () => {
    const rejected: unknown[] = [
      undefined,
      null,
      'quest',
      [],
      { kind: 'app' },
      { kind: 'app', destination: 7 },
      { kind: 'app', destination: 'quest', url: 'https://x.test' },
      { kind: 'external' },
      { kind: 'external', url: 'https://x.test', destination: 'quest' },
      { kind: 'deeplink', destination: 'quest' },
      { kind: 'app', destination: 'x'.repeat(201) },
      { kind: 'external', url: `https://a.test/${'x'.repeat(2048)}` },
    ];
    for (const link of rejected) {
      await expectRejected(() => body({ widgets: [widget({ link })] }), /link/);
    }
  });
});

describe('FloatingWidgetQueryDto', () => {
  async function query(value: unknown) {
    return pipe.transform(value, {
      type: 'query',
      metatype: FloatingWidgetQueryDto,
    });
  }

  it('accepts an omitted or short country', async () => {
    await expect(query({})).resolves.toEqual({});
    await expect(query({ country: 'VN' })).resolves.toEqual({ country: 'VN' });
  });

  it('400s an over-long, repeated or unknown query parameter', async () => {
    await expectRejected(() => query({ country: 'x'.repeat(61) }), /country/);
    await expectRejected(() => query({ country: ['TH', 'VN'] }), /country/);
    await expectRejected(
      () => query({ country: 'TH', debug: '1' }),
      /debug should not exist/,
    );
  });
});

describe('FloatingWidgetMediaQueryDto', () => {
  async function query(value: unknown) {
    return pipe.transform(value, {
      type: 'query',
      metatype: FloatingWidgetMediaQueryDto,
    });
  }

  it('accepts no kind, static or animated', async () => {
    await expect(query({})).resolves.toEqual({});
    await expect(query({ kind: 'static' })).resolves.toEqual({
      kind: 'static',
    });
    await expect(query({ kind: 'animated' })).resolves.toEqual({
      kind: 'animated',
    });
  });

  it('400s any other kind or query key', async () => {
    await expectRejected(() => query({ kind: 'video' }), /kind/);
    await expectRejected(
      () => query({ folder: 'withdraw-slips' }),
      /folder should not exist/,
    );
  });
});
