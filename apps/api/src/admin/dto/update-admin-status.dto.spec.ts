import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateAdminDto, UpdateRequestWithdrawDto } from './update-admin.dto';

describe('admin mutation DTO allowlists', () => {
  it('accepts a supported withdrawal status', async () => {
    const dto = plainToInstance(UpdateRequestWithdrawDto, {
      id: '507f1f77bcf86cd799439011',
      status: 'rejected',
    });

    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('accepts awaiting_payout_details as an admin-settable status', async () => {
    const dto = plainToInstance(UpdateRequestWithdrawDto, {
      id: '507f1f77bcf86cd799439011',
      status: 'awaiting_payout_details',
    });

    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('rejects an arbitrary withdrawal status', async () => {
    const dto = plainToInstance(UpdateRequestWithdrawDto, {
      id: '507f1f77bcf86cd799439011',
      status: 'processing',
    });

    const errors = await validate(dto);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          property: 'status',
          constraints: expect.objectContaining({ isIn: expect.any(String) }),
        }),
      ]),
    );
  });

  // #4262: UpdateAdminDto.role is a slug (built-in or custom admin_roles id),
  // not @IsIn(ADMIN_ASSIGNABLE_ROLES). Unknown ids are refused in
  // AdminService.requireAssignableAdminRole — the DTO only shapes the string.
  it('rejects an admin role that is not a slug', async () => {
    const dto = plainToInstance(UpdateAdminDto, { role: 'Not A Role!' });

    const errors = await validate(dto);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          property: 'role',
          constraints: expect.objectContaining({
            matches: expect.any(String),
          }),
        }),
      ]),
    );
  });

  it('accepts a slug-shaped role at the DTO boundary', async () => {
    const dto = plainToInstance(UpdateAdminDto, { role: 'owner' });

    await expect(validate(dto)).resolves.toHaveLength(0);
  });
});
