import { NotFoundException } from '@nestjs/common';

import { AuthController } from './auth.controller';

function makeController(): AuthController {
  return new AuthController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
}

describe('AuthController native browser handoff kill switch', () => {
  it('rejects init, authenticated mint, and callback exchange', async () => {
    const controller = makeController();

    await expect(
      controller.initializeMobileAuthHandoff(),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller.mintMobileAuthHandoff(
        { user: { sub: '507f191e810c19729de860ea' } } as never,
        { code_challenge: 'C'.repeat(43), state: 'a'.repeat(32) },
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller.exchangeMobileAuthHandoff({
        code: 'b'.repeat(64),
        code_verifier: 'c'.repeat(64),
        state: 'a'.repeat(32),
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
