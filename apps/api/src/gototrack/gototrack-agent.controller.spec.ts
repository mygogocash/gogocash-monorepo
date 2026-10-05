import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { GototrackAgentController } from './gototrack-agent.controller';
import { ACTIVATE_RATE_LIMIT, DETECT_RATE_LIMIT } from './gototrack-rate-limit';

/**
 * activate-cashback delegates to the same GototrackService.activate that
 * GototrackController.activate protects with a rate limit — both front the
 * same paid InvolveService.createAffiliate mint. This route previously
 * carried only FirebaseAuthGuard, so it was a second, unthrottled path to
 * the same provider call. Pin the guard wiring and the shared budget (and
 * its exact order — auth before rate limit, so unauthenticated requests
 * never consume the shared per-IP budget) so a regression fails here rather
 * than in production.
 */
/**
 * #972 defect 1 — `GET /agent/v1/gototrack/merchants/search` declared
 * `@UseGuards(RateLimitGuard)` only, so it published the merchant catalogue AND
 * its cashback rates to the open internet, and handed anonymous callers a
 * repeated full-collection read against Mongo (Atlas M0 = 512 MB): each call
 * full-reads `gogosense_merchants` and filters in memory.
 *
 * The sibling `GET /gototrack/merchants/search` on GototrackController was
 * already behind FirebaseAuthGuard, so the agent route was an unauthenticated
 * duplicate of an authenticated one — an accident rather than a documented
 * decision. Nothing pinned it either: this spec previously covered
 * activate-cashback only.
 */
describe('GototrackAgentController > merchants/search route guards', () => {
  it('given the agent merchants search handler > authenticates before enforcing the rate limit, in that exact order', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      GototrackAgentController.prototype.searchMerchants,
    );
    expect(guards).toEqual([
      FirebaseAuthGuard,
      TermsAcceptanceGuard,
      RateLimitGuard,
    ]);
  });

  it('given the agent merchants search handler > keeps its own read budget', () => {
    const options = Reflect.getMetadata(
      RATE_LIMIT_KEY,
      GototrackAgentController.prototype.searchMerchants,
    );
    expect(options).toEqual({ windowMs: 60_000, max: 60 });
  });
});

/**
 * match-merchant → GototrackService.detect. #972 defect 2 put DETECT_RATE_LIMIT
 * on POST /gototrack/detect and pinned an explicit shared `key` "so a later
 * second detect surface shares this ceiling instead of silently doubling it" —
 * but left this existing second surface on FirebaseAuthGuard alone. Without the
 * shared budget, any JWT holder (or MCP agent looping match_merchant) can write
 * unbounded detection events and full-read `gogosense_merchants` per call.
 */
describe('GototrackAgentController > match-merchant route guards', () => {
  it('given the match-merchant handler > declares the shared detect-write budget', () => {
    const options = Reflect.getMetadata(
      RATE_LIMIT_KEY,
      GototrackAgentController.prototype.matchMerchant,
    );
    expect(options).toEqual(DETECT_RATE_LIMIT);
  });

  it('given the match-merchant handler > authenticates before enforcing the rate limit, in that exact order', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      GototrackAgentController.prototype.matchMerchant,
    );
    expect(guards).toEqual([
      FirebaseAuthGuard,
      TermsAcceptanceGuard,
      RateLimitGuard,
    ]);
  });
});

describe('GototrackAgentController > activate-cashback route guards', () => {
  it('given the activate-cashback handler > declares the shared rate-limit budget', () => {
    const options = Reflect.getMetadata(
      RATE_LIMIT_KEY,
      GototrackAgentController.prototype.activateCashback,
    );
    expect(options).toEqual(ACTIVATE_RATE_LIMIT);
  });

  it('given the activate-cashback handler > authenticates before enforcing the rate limit, in that exact order', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      GototrackAgentController.prototype.activateCashback,
    );
    expect(guards).toEqual([
      FirebaseAuthGuard,
      TermsAcceptanceGuard,
      RateLimitGuard,
    ]);
  });
});

describe('GototrackAgentController > activate-cashback client build (#3096)', () => {
  it('passes the caller build header through to the activation tap', async () => {
    const agentService = {
      activateCashback: jest.fn().mockResolvedValue({ ok: true }),
    };
    const controller = new GototrackAgentController(agentService as never);
    const body = { merchantId: 'merchant-shopee' } as never;

    await controller.activateCashback(body, {
      user: { sub: 'user-1' },
      headers: { 'x-gogocash-client': 'android/1.0.10' },
    } as never);

    expect(agentService.activateCashback).toHaveBeenCalledWith('user-1', body, {
      platform: 'android',
      version: '1.0.10',
    });
  });
});
