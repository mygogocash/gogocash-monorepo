import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RegisterXtraClickDto } from './create-involve.dto';

/**
 * `POST /involve/xtra-click` accepts only server-resolved offer/shop ids.
 * Client-supplied user ids / destinations are intentionally absent from this
 * DTO so attribution cannot be pre-authorised for another member.
 */
describe('RegisterXtraClickDto attribution contract', () => {
  it('RegisterXtraClickDto > given a numeric offer_id > then accepts', async () => {
    const dto = plainToInstance(RegisterXtraClickDto, {
      offer_id: 4242,
      shop_id: 909,
    });

    await expect(validate(dto)).resolves.toHaveLength(0);
    expect(dto.offer_id).toBe(4242);
    expect(dto.shop_id).toBe(909);
  });

  it.each([undefined, null, '4242', 42.5, [], {}])(
    'RegisterXtraClickDto > given non-integer offer_id %p > then rejects',
    async (offer_id) => {
      const dto = plainToInstance(RegisterXtraClickDto, {
        offer_id,
        shop_id: 909,
      });
      const errors = await validate(dto);
      expect(errors.some((error) => error.property === 'offer_id')).toBe(true);
    },
  );

  it.each([undefined, null, '909', 9.5, [], {}])(
    'RegisterXtraClickDto > given non-integer shop_id %p > then rejects',
    async (shop_id) => {
      const dto = plainToInstance(RegisterXtraClickDto, {
        offer_id: 4242,
        shop_id,
      });
      const errors = await validate(dto);
      expect(errors.some((error) => error.property === 'shop_id')).toBe(true);
    },
  );

  it('RegisterXtraClickDto > given only offer_id decorated on the class > then has no user_id or deeplink validators', () => {
    const decorated = Reflect.getMetadata(
      'design:type',
      RegisterXtraClickDto.prototype,
      'offer_id',
    );
    expect(decorated).toBe(Number);
    expect(
      Reflect.getMetadata(
        'design:type',
        RegisterXtraClickDto.prototype,
        'user_id',
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        'design:type',
        RegisterXtraClickDto.prototype,
        'deeplink',
      ),
    ).toBeUndefined();
  });
});
