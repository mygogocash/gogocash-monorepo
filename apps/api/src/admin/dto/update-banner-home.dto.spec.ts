import 'reflect-metadata';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { UpdateBannerHomeBodyDto } from './update-admin.dto';

/**
 * Admin banner-home accepts per-slot multipart updates: only the edited slot's
 * link/enabled/dates (and optional file) are sent. Omitted slots must not 400.
 */
const errorsFor = async (plain: Record<string, unknown>) =>
  validate(plainToInstance(UpdateBannerHomeBodyDto, plain));

const hasError = (errors: { property: string }[], property: string): boolean =>
  errors.some((e) => e.property === property);

describe('UpdateBannerHomeDto banner destination (#1412)', () => {
  it('given no link_kind > then the slot stays valid and reads as external', async () => {
    // Every banner in production predates #1412 and sends no kind at all.
    expect(
      await errorsFor({ link_1: 'https://partner.example/promo' }),
    ).toHaveLength(0);
  });

  it('given kind=external with a pasted URL > then it is accepted unchanged', async () => {
    expect(
      await errorsFor({
        link_1: 'https://partner.example/promo',
        link_kind_1: 'external',
      }),
    ).toHaveLength(0);
  });

  it('given kind=app with a known destination > then it is accepted', async () => {
    expect(
      await errorsFor({ link_2: 'quest', link_kind_2: 'app' }),
    ).toHaveLength(0);
    // Parameterised destinations carry their id after a colon.
    expect(
      await errorsFor({
        link_3: 'shop:65f0a1b2c3d4e5f6a7b8c9d0',
        link_kind_3: 'app',
      }),
    ).toHaveLength(0);
  });

  /*
   * The property that makes the discriminator safe on live data: a slot cannot
   * claim `app` while its link is still a pasted URL, or the customer app would
   * try to route to a URL and dead-end a real member. The refusal belongs here,
   * in front of the admin at save time.
   */
  it('given kind=app but the link is still a URL > then it is refused', async () => {
    const errors = await errorsFor({
      link_1: 'https://app.gogocash.co/quest',
      link_kind_1: 'app',
    });

    expect(hasError(errors, 'link_kind_1')).toBe(true);
  });

  it('given kind=app but the destination is unknown or incomplete > then it is refused', async () => {
    for (const link of ['nope', '/quest', 'shop', 'shop:', '']) {
      const errors = await errorsFor({ link_4: link, link_kind_4: 'app' });
      expect(hasError(errors, 'link_kind_4')).toBe(true);
    }
  });

  it('given an unrecognised kind > then it is refused', async () => {
    const errors = await errorsFor({ link_5: 'quest', link_kind_5: 'in-app' });
    expect(hasError(errors, 'link_kind_5')).toBe(true);
  });
});

describe('UpdateBannerHomeDto validation', () => {
  it('given a single-slot partial body > then there are no validation errors', async () => {
    const errors = await errorsFor({
      link_1: '',
      enabled_1: 'true',
      start_date_1: '',
      end_date_1: '',
      link_3: '/promo',
      enabled_3: 'true',
      start_date_3: '2026-07-01',
      end_date_3: '2026-07-31',
    });

    expect(errors).toHaveLength(0);
  });

  it('given multipart bodies that omit image fields > then image slots are not validated on body', async () => {
    const errors = await errorsFor({
      link_1: '',
      enabled_1: 'true',
      start_date_1: '2026-06-27',
      end_date_1: '',
    });

    expect(errors).toHaveLength(0);
    expect(errors.some((error) => error.property.startsWith('image_'))).toBe(
      false,
    );
  });

  it('given clear_image for one slot > then there are no validation errors', async () => {
    const errors = await errorsFor({
      link_2: '',
      enabled_2: 'false',
      start_date_2: '',
      end_date_2: '',
      clear_image_2: 'true',
    });

    expect(errors).toHaveLength(0);
  });

  it('given a non-string link for a sent slot > then validation reports that link error', async () => {
    const errors = await errorsFor({
      link_1: 123,
    });

    expect(hasError(errors, 'link_1')).toBe(true);
  });
});
