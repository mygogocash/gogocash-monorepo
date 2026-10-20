import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { ACTIVATE_RATE_LIMIT, DETECT_RATE_LIMIT } from './gototrack-rate-limit';
import { GototrackController } from './gototrack.controller';

/**
 * activate reaches the same paid InvolveService.createAffiliate mint as the
 * rate-limited /involve/create-affiliate, but previously carried only
 * FirebaseAuthGuard. This pins the guard wiring and the shared budget so a
 * regression that drops the rate limit (or reorders the guards) fails here
 * rather than in production.
 *
 * The guard-order assertion below compares the array itself (not membership)
 * and by class reference (not `.name` strings), following the idiom in
 * `catalog/catalog-rbac.spec.ts` — auth must run before the rate limiter so
 * unauthenticated requests never consume the shared per-IP budget.
 */
describe('GototrackController > activate route guards', () => {
  it('given the activate handler > declares a rate-limit budget', () => {
    const options = Reflect.getMetadata(
      RATE_LIMIT_KEY,
      GototrackController.prototype.activate,
    );
    expect(options).toEqual(ACTIVATE_RATE_LIMIT);
  });

  it('given the activate budget > matches the sibling mint route budget and pins an explicit shared bucket key', () => {
    expect(ACTIVATE_RATE_LIMIT).toEqual({
      windowMs: 60_000,
      max: 10,
      key: 'gototrack:activate-mint',
    });
  });

  it('given the activate handler > authenticates before enforcing the rate limit, in that exact order', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      GototrackController.prototype.activate,
    );
    expect(guards).toEqual([
      FirebaseAuthGuard,
      TermsAcceptanceGuard,
      RateLimitGuard,
    ]);
  });
});

/**
 * #972 defect 2 — `POST /gototrack/detect` carried FirebaseAuthGuard only. The
 * 5-minute per-package cooldown that bounds its volume is entirely CLIENT-side
 * (`apps/app/src/gototrack/detectionRunner.ts`), so any authenticated caller
 * could write unbounded documents into `gogosense_detection_events`, each one
 * triggering a full-catalogue in-memory match. That is direct pressure on the
 * cost pillar and on the Atlas M0 tier, and the cheapest way to bloat a
 * collection that had no retention bound.
 *
 * The budget is sized to the real client cadence: a 5-minute per-package
 * cooldown means a device legitimately posts single-digit calls per minute even
 * while switching between several merchant apps.
 */
describe('GototrackController > detect route guards', () => {
  it('given the detect handler > declares a rate-limit budget', () => {
    const options = Reflect.getMetadata(
      RATE_LIMIT_KEY,
      GototrackController.prototype.detect,
    );
    expect(options).toEqual(DETECT_RATE_LIMIT);
  });

  it('given the detect budget > allows the real client cadence and no more', () => {
    expect(DETECT_RATE_LIMIT).toEqual({
      windowMs: 60_000,
      max: 30,
      key: 'gototrack:detect-write',
    });
  });

  it('given the detect handler > authenticates before enforcing the rate limit, in that exact order', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      GototrackController.prototype.detect,
    );
    expect(guards).toEqual([
      FirebaseAuthGuard,
      TermsAcceptanceGuard,
      RateLimitGuard,
    ]);
  });
});

describe('GototrackController > merchants route guards', () => {
  it('given the merchants list handler > requires authentication', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      GototrackController.prototype.getMerchants,
    );
    expect(guards).toEqual([FirebaseAuthGuard, TermsAcceptanceGuard]);
  });

  it('given the merchants search handler > requires authentication', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      GototrackController.prototype.searchMerchants,
    );
    expect(guards).toEqual([FirebaseAuthGuard, TermsAcceptanceGuard]);
  });

  it('given the merchants list handler > returns the projected shape', async () => {
    const service = {
      listCatalogMerchants: jest.fn(() =>
        Promise.resolve([{ merchant_id: 'x' }]),
      ),
    };
    const controller = new GototrackController(service as never);
    await controller.getMerchants('VN');
    expect(service.listCatalogMerchants).toHaveBeenCalledWith('VN');
  });

  it('given the merchants search handler > returns the projected shape', async () => {
    const service = {
      searchPublicMerchants: jest.fn(() => Promise.resolve([])),
    };
    const controller = new GototrackController(service as never);
    await controller.searchMerchants('shopee', 'TH');
    expect(service.searchPublicMerchants).toHaveBeenCalledWith('shopee', 'TH');
  });
});

describe('GototrackController > activate client build (#3096)', () => {
  it('passes the app build from X-GoGoCash-Client to the tap record', async () => {
    const service = { activate: jest.fn().mockResolvedValue({ ok: true }) };
    const controller = new GototrackController(service as never);
    const body = { merchantId: 'merchant-shopee' } as never;

    await controller.activate(body, {
      user: { sub: 'user-1' },
      headers: { 'x-gogocash-client': 'ios/1.0.10' },
    } as never);
    await controller.activate(body, {
      user: { sub: 'user-1' },
      headers: { 'x-gogocash-client': 'ios/not-a-version' },
    } as never);

    expect(service.activate).toHaveBeenNthCalledWith(1, 'user-1', body, {
      platform: 'ios',
      version: '1.0.10',
    });
    // Malformed: dropped, and the activation still runs.
    expect(service.activate).toHaveBeenNthCalledWith(
      2,
      'user-1',
      body,
      undefined,
    );
  });
});
