import 'reflect-metadata';

import { Test, TestingModule } from '@nestjs/testing';

import { AppChromeController } from './app-chrome.controller';
import { AppChromeService } from './app-chrome.service';

const GUARDS_METADATA = '__guards__';

describe('AppChromeController', () => {
  let controller: AppChromeController;
  let appChromeService: { getPublicChrome: jest.Mock };

  beforeEach(async () => {
    appChromeService = {
      getPublicChrome: jest.fn().mockResolvedValue({
        market: null,
        bottom_nav_4: 'quest',
        profile_quest_history: true,
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [AppChromeController],
      providers: [{ provide: AppChromeService, useValue: appChromeService }],
    }).compile();

    controller = moduleRef.get(AppChromeController);
  });

  it('read > given recorded rows > then answers with the resolved chrome', async () => {
    appChromeService.getPublicChrome.mockResolvedValue({
      market: 'PH',
      bottom_nav_4: 'favorites',
      profile_quest_history: false,
    });

    await expect(controller.read('PH')).resolves.toEqual({
      market: 'PH',
      bottom_nav_4: 'favorites',
      profile_quest_history: false,
    });
    expect(appChromeService.getPublicChrome).toHaveBeenCalledWith('PH');
  });

  /**
   * The bottom bar reads this BEFORE anyone can sign in (the region picker
   * is the market signal), so a guard here would be a deadlock, not a
   * hardening. Deliberately unauthenticated: the response says which 4th
   * tab to draw and carries nothing private.
   *
   * Would fail if someone reflexively added `AuthAdminGuard` or a Firebase
   * guard to this controller.
   */
  it('carries no guard, so a signed-out device can read it', () => {
    const classGuards =
      (Reflect.getMetadata(
        GUARDS_METADATA,
        AppChromeController,
      ) as unknown[]) ?? [];
    const methodGuards =
      (Reflect.getMetadata(
        GUARDS_METADATA,
        AppChromeController.prototype.read,
      ) as unknown[]) ?? [];

    expect([...classGuards, ...methodGuards]).toEqual([]);
  });
});
