import { ConflictException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';

import { IOS_EQUIVALENT_LOGIN_RULE_MESSAGE } from '@gogocash/contracts';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthProviderAvailabilityService } from './auth-provider-availability.service';
import { AuthProviderAvailabilityEntry } from './schemas/auth-provider-availability.schema';

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.com', role: 'superadmin' };

describe('AuthProviderAvailabilityService', () => {
  let service: AuthProviderAvailabilityService;
  let entryModel: { find: jest.Mock; bulkWrite: jest.Mock };
  let activity: { append: jest.Mock };

  const storedEntries = (rows: unknown[]) => {
    entryModel.find.mockReturnValue({
      lean: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(rows) }),
    });
  };

  beforeEach(async () => {
    entryModel = {
      find: jest.fn(),
      bulkWrite: jest.fn().mockResolvedValue({}),
    };
    storedEntries([]);
    activity = { append: jest.fn().mockResolvedValue(undefined) };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        AuthProviderAvailabilityService,
        {
          provide: getModelToken(AuthProviderAvailabilityEntry.name),
          useValue: entryModel,
        },
        { provide: AdminActivityService, useValue: activity },
      ],
    }).compile();

    service = moduleRef.get(AuthProviderAvailabilityService);
  });

  /**
   * The load-bearing test for this module.
   *
   * App Review rejected submission 64251591-0394-46a3-a9d5-10d3111b83bd on
   * 2026-08-13 under Guideline 4.8 for exactly this state. Now that the matrix
   * is admin-editable, an admin must be physically unable to save it again: for
   * a LIVE listing Apple can pull the app rather than merely reject an update.
   */
  it('applyPatch > given iOS would offer Google with Apple off > then refuses and names the rule', async () => {
    await expect(
      service.applyPatch({ ios: { google: true } }, ACTOR),
    ).rejects.toThrow(IOS_EQUIVALENT_LOGIN_RULE_MESSAGE);
  });

  it('applyPatch > given iOS would offer Google with Apple off > then refuses with 409', async () => {
    // 409 is the contract the admin UI branches on to render the rule text
    // instead of a generic "error" toast. A 400 would read as "malformed body".
    await expect(
      service.applyPatch({ ios: { google: true } }, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  /**
   * The patch is a DELTA, so the rule has to be evaluated against the state the
   * save would produce — not against the delta alone.
   *
   * Turning Apple off is innocent in isolation: on its own it enables nothing.
   * Against a matrix where Google is already live on iOS it is precisely the
   * rejected configuration, arrived at from the other direction.
   */
  it('applyPatch > given Apple switched off while Google is already live on iOS > then refuses', async () => {
    storedEntries([
      { platform: 'ios', provider: 'apple', enabled: true },
      { platform: 'ios', provider: 'google', enabled: true },
    ]);

    await expect(
      service.applyPatch({ ios: { apple: false } }, ACTOR),
    ).rejects.toThrow(IOS_EQUIVALENT_LOGIN_RULE_MESSAGE);
  });

  /**
   * One upsert per cell the admin actually touched. Rewriting the whole matrix
   * would let a stale browser tab silently revert a provider another admin
   * changed a minute ago, and would stamp `updated_by` on rows this admin never
   * looked at.
   */
  it('applyPatch > given a legal change > then upserts only the cells in the patch', async () => {
    storedEntries([{ platform: 'ios', provider: 'apple', enabled: true }]);

    await service.applyPatch({ ios: { google: true } }, ACTOR);

    expect(entryModel.bulkWrite).toHaveBeenCalledWith([
      {
        updateOne: {
          filter: { platform: 'ios', provider: 'google' },
          update: {
            $set: expect.objectContaining({
              enabled: true,
              updated_by: ACTOR.id,
            }),
          },
          upsert: true,
        },
      },
    ]);
  });

  /**
   * A provider vanishing from the sign-in screen looks identical to an outage.
   * The activity row is what turns "login is broken" into "an admin turned this
   * off at 09:15", so it records the cell, both values, and who.
   */
  it('applyPatch > given a legal change > then records who changed which cell, from what to what', async () => {
    storedEntries([
      { platform: 'web', provider: 'google', enabled: true },
      { platform: 'ios', provider: 'apple', enabled: true },
    ]);

    await service.applyPatch({ web: { google: false } }, ACTOR);

    expect(activity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_type: 'admin',
        actor_id: ACTOR.id,
        actor_label: ACTOR.label,
        action: 'auth_provider_availability.updated',
        entity_type: 'auth_provider_availability',
        entity_id: 'web.google',
        metadata: expect.objectContaining({ from: true, to: false }),
      }),
    );
  });

  // --- Guards. Each names a production change that would break it. ---

  /**
   * Would fail if the rail were applied to every platform instead of iOS.
   * Guideline 4.8 is an App Store rule with no Play or web equivalent, so
   * enforcing it everywhere would cost signups to satisfy a rule that does not
   * exist there.
   */
  it('applyPatch > given Android offers Google with Apple off > then allows it', async () => {
    await expect(
      service.applyPatch({ android: { google: true } }, ACTOR),
    ).resolves.toBeDefined();
  });

  /** Would fail if the rail treated "any provider enabled" as the violation. */
  it('applyPatch > given iOS offers Apple alone > then allows it', async () => {
    await expect(
      service.applyPatch({ ios: { apple: true } }, ACTOR),
    ).resolves.toBeDefined();
  });

  /** Would fail if validation were moved after the write. */
  it('applyPatch > given the rail refuses > then persists nothing and records nothing', async () => {
    await expect(
      service.applyPatch({ ios: { google: true } }, ACTOR),
    ).rejects.toThrow();

    expect(entryModel.bulkWrite).not.toHaveBeenCalled();
    expect(activity.append).not.toHaveBeenCalled();
  });

  it('getMatrix > given recorded rows > then returns them grouped by platform', async () => {
    storedEntries([
      { platform: 'ios', provider: 'apple', enabled: true },
      { platform: 'ios', provider: 'google', enabled: false },
      { platform: 'web', provider: 'line', enabled: true },
    ]);

    await expect(service.getMatrix()).resolves.toEqual({
      ios: { apple: true, google: false },
      web: { line: true },
    });
  });

  /**
   * Day-one behaviour, and the reason the rollout is safe: an empty collection
   * records no opinion, so every consumer falls back to its compiled default
   * and nothing about today's sign-in screen changes.
   */
  it('getMatrix > given an empty collection > then returns an empty matrix', async () => {
    await expect(service.getMatrix()).resolves.toEqual({});
  });
});
