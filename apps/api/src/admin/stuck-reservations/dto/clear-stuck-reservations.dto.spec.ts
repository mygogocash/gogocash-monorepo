import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import {
  ClearStuckReservationsDto,
  MAX_CLEAR_BATCH,
} from './clear-stuck-reservations.dto';

describe('ClearStuckReservationsDto', () => {
  it('accepts a plain array of reservation id strings', async () => {
    const dto = plainToInstance(ClearStuckReservationsDto, {
      reservation_ids: ['res-1', 'res-2'],
    });

    const errors = await validate(dto);

    expect(errors).toHaveLength(0);
  });

  it('accepts a missing reservation_ids (defaults to an empty clear)', async () => {
    const dto = plainToInstance(ClearStuckReservationsDto, {});

    const errors = await validate(dto);

    expect(errors).toHaveLength(0);
  });

  // BLOCKER 2 (final whole-branch review): without a real class DTO,
  // NestJS's global ValidationPipe never ran class-validator on this body at
  // all, so an operator-injection payload like
  // `{"reservation_ids":[{"$gt":""}]}` reached `findOne({ _id: id })` /
  // `updateOne({ _id: id })` unchecked. This proves a non-string element is
  // now rejected before it ever reaches the service.
  it('rejects an array containing a non-string element', async () => {
    const dto = plainToInstance(ClearStuckReservationsDto, {
      reservation_ids: ['res-1', { $gt: '' }],
    });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === 'reservation_ids')).toBe(
      true,
    );
  });

  it('rejects a batch larger than the sweep can ever alert on in one pass', async () => {
    const dto = plainToInstance(ClearStuckReservationsDto, {
      reservation_ids: Array.from(
        { length: MAX_CLEAR_BATCH + 1 },
        (_, index) => `res-${index}`,
      ),
    });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === 'reservation_ids')).toBe(
      true,
    );
  });

  it('accepts a batch exactly at the cap', async () => {
    const dto = plainToInstance(ClearStuckReservationsDto, {
      reservation_ids: Array.from(
        { length: MAX_CLEAR_BATCH },
        (_, index) => `res-${index}`,
      ),
    });

    const errors = await validate(dto);

    expect(errors).toHaveLength(0);
  });
});
