import {
  MODULE_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { AdminBannerService } from 'src/admin/admin-banner.service';
import { AdminMerchandisingService } from 'src/admin/admin-merchandising.service';
import { AdminController } from 'src/admin/admin.controller';
import { AdminModule } from 'src/admin/admin.module';
import { MissingOrderPartnerTracer } from 'src/admin/missing-orders/missing-order-partner-tracer.service';
import { GototrackActivationEvent } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { QuestOutbox } from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { UserModule } from 'src/user/user.module';
import { UserService } from 'src/user/user.service';

const importsOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];

const providersOf = (mod: unknown): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];

/**
 * Boot guard. AdminModule used to re-provide UserService without registering
 * every model UserService injects. Adding QuestTaskActivity to UserService
 * then crashed Railway bootstrap with UnknownDependenciesException in
 * AdminModule — the previous SUCCESS deploy stayed online while promote failed.
 */
describe('AdminModule UserService wiring', () => {
  it('imports UserModule instead of re-providing UserService', () => {
    expect(importsOf(AdminModule)).toContain(UserModule);
    expect(providersOf(AdminModule)).not.toContain(UserService);
  });
});

const featureModelTokens = (): unknown[] =>
  importsOf(AdminModule).flatMap((imported) =>
    (
      (imported as { providers?: Array<{ provide?: unknown }> }).providers ?? []
    ).map((provider) => provider.provide),
  );

/**
 * Boot guard for the claim tracer: it injects the activation-event model,
 * which AdminModule must register itself or Nest refuses to start.
 */
describe('AdminModule missing-order tracer wiring', () => {
  it('provides MissingOrderPartnerTracer with every model it injects', () => {
    expect(providersOf(AdminModule)).toContain(MissingOrderPartnerTracer);
    for (const name of [
      Offer.name,
      Deeplink.name,
      GototrackActivationEvent.name,
      TrackingTap.name,
    ]) {
      expect(featureModelTokens()).toContain(getModelToken(name));
    }
  });
});

/*
 * #2819 — ReferralsService takes the quest outbox as @Optional, so a missing
 * registration would not stop the boot. It would silently approve claims that
 * pay the inviter cash and never queue their join points, which is the gap the
 * injection exists to close.
 */
describe('AdminModule referral claim approval wiring', () => {
  it('registers the quest outbox the claim approval queues join points on', () => {
    expect(featureModelTokens()).toContain(getModelToken(QuestOutbox.name));
  });
});

const exportsOf = (mod: unknown): unknown[] => {
  if (typeof mod === 'function') {
    return (
      (Reflect.getMetadata(MODULE_METADATA.EXPORTS, mod) as unknown[]) ?? []
    );
  }
  return (mod as { exports?: unknown[] } | undefined)?.exports ?? [];
};

/** Every constructor dependency token, honouring `@InjectModel` overrides. */
const injectedTokens = (target: object): unknown[] => {
  const paramTypes =
    (Reflect.getMetadata(PARAMTYPES_METADATA, target) as unknown[]) ?? [];
  const declared =
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) as Array<{
      index: number;
      param: unknown;
    }>) ?? [];
  return paramTypes.map(
    (type, index) => declared.find((dep) => dep.index === index)?.param ?? type,
  );
};

/**
 * Boot guard for the CMS services split out of AdminService: each is a
 * provider, the controller injects it, and every model or service it injects
 * is registered here or exported by an imported module.
 */
describe('AdminModule CMS service wiring', () => {
  const resolvable = new Set<unknown>([
    ...providersOf(AdminModule),
    ...featureModelTokens(),
    ...importsOf(AdminModule).flatMap(exportsOf),
  ]);

  it.each([AdminBannerService, AdminMerchandisingService])(
    'provides %p with every dependency it injects',
    (service) => {
      expect(providersOf(AdminModule)).toContain(service);
      expect(injectedTokens(AdminController)).toContain(service);
      const tokens = injectedTokens(service);
      expect(tokens.length).toBeGreaterThan(0);
      for (const token of tokens) {
        expect(resolvable.has(token)).toBe(true);
      }
    },
  );
});
