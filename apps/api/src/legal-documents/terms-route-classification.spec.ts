import { GUARDS_METADATA } from '@nestjs/common/constants';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { AuthController } from 'src/auth/auth.controller';
import { UserController } from 'src/user/user.controller';
import { WithdrawController } from 'src/withdraw/withdraw.controller';
import { AccountClosurePayoutController } from 'src/withdraw/account-closure-payout.controller';
import { PdpaController } from 'src/pdpa/pdpa.controller';
import { CustomerBillingController } from 'src/customer-billing/customer-billing.controller';
import { CommerceController } from 'src/catalog/catalog.controller';
import { GototrackController } from 'src/gototrack/gototrack.controller';
import { GototrackAgentController } from 'src/gototrack/gototrack-agent.controller';
import { InvolveController } from 'src/involve/involve.controller';
import { AffiliateController } from 'src/affiliate/affiliate.controller';
import { PointController } from 'src/point/point.controller';
import { OfferController } from 'src/offer/offer.controller';
import { NotificationController } from 'src/notification/notification.controller';
import { QuestTaskProgressController } from 'src/quest-task-engine/quest-task-progress.controller';
import { UserRatingController } from 'src/admin/credit-scores/user-rating.controller';
import { SavedController } from 'src/saved/saved.controller';
import { SupportChatController } from 'src/support-inbox/support-chat.controller';
import { CampaignUpdatesController } from 'src/notification-campaign/campaign-updates.controller';
import { DailyCheckinController } from 'src/daily-checkin/daily-checkin.controller';
import { PlayIntegrityController } from 'src/play-integrity/play-integrity.controller';
import { GolinkController } from 'src/golink/golink.controller';
import { GoLinkPreviewSignInGuard } from 'src/golink/golink-preview-sign-in.guard';
import { LegalDocumentController } from './legal-document.controller';
import { TermsAcceptanceGuard } from './terms-acceptance.guard';
import { TERMS_ACCESS_KEY } from './terms-access.decorator';

const CUSTOMER_CONTROLLERS = [
  // Saved shops and saved products (hearts), `current_required`.
  SavedController,
  // In-app support chat (`/support/chat`), `essential`: a member blocked on
  // new Terms can still reach support (plan T5).
  SupportChatController,
  // "GoGoCash updates" feed (`/notifications/updates`), `current_required`.
  CampaignUpdatesController,
  // Daily Rewards (`/rewards/daily-checkin`), `current_required`: claiming
  // grants points, so it needs the latest Terms (owner decision 2026-09-27).
  DailyCheckinController,
  AuthController,
  UserController,
  WithdrawController,
  // #3113 slice 2: GET /withdraw/account-closure-payout, `essential` like
  // every withdraw route.
  AccountClosurePayoutController,
  PdpaController,
  CustomerBillingController,
  CommerceController,
  GototrackController,
  GototrackAgentController,
  InvolveController,
  PointController,
  OfferController,
  NotificationController,
  QuestTaskProgressController,
  UserRatingController,
  LegalDocumentController,
  PlayIntegrityController,
  // #2587 — GoGoLink paste-to-resolve requires a member while
  // GOLINK_PREVIEW_REQUIRE_SIGNIN=1 (founder decision 2026-10-03).
  GolinkController,
];

/**
 * Guards that run FirebaseAuthGuard and then TermsAcceptanceGuard themselves,
 * behind a runtime flag, instead of being attached next to them. The Terms
 * order is inside the guard (pinned by its own spec), so the sweep checks
 * only that the route still declares a Terms classification: the day the flag
 * is on, TermsAcceptanceGuard throws 500 for a route without one.
 */
const DELEGATING_MEMBER_GUARDS: readonly unknown[] = [GoLinkPreviewSignInGuard];

describe('authenticated customer Terms route inventory', () => {
  it.each(CUSTOMER_CONTROLLERS)(
    '%p classifies every Firebase-authenticated route and orders Terms after auth',
    (controller) => {
      for (const methodName of Object.getOwnPropertyNames(
        controller.prototype,
      )) {
        if (methodName === 'constructor') continue;
        const handler = controller.prototype[methodName];
        if (typeof handler !== 'function') continue;
        const methodGuards = (Reflect.getMetadata(GUARDS_METADATA, handler) ??
          []) as unknown[];
        const classGuards = (Reflect.getMetadata(GUARDS_METADATA, controller) ??
          []) as unknown[];
        const guards = [...classGuards, ...methodGuards];
        const delegating = guards.some((guard) =>
          DELEGATING_MEMBER_GUARDS.includes(guard),
        );
        if (!guards.includes(FirebaseAuthGuard) && !delegating) continue;

        if (!delegating) {
          expect({ controller: controller.name, methodName, guards }).toEqual(
            expect.objectContaining({
              guards: expect.arrayContaining([TermsAcceptanceGuard]),
            }),
          );
          expect(guards.indexOf(TermsAcceptanceGuard)).toBeGreaterThan(
            guards.indexOf(FirebaseAuthGuard),
          );
        }
        const classification =
          Reflect.getMetadata(TERMS_ACCESS_KEY, handler) ??
          Reflect.getMetadata(TERMS_ACCESS_KEY, controller);
        expect(['essential', 'current_required']).toContain(classification);
      }
    },
  );

  // #2587 — the sweep above must actually see the flag-conditional route, not
  // skip it for lacking a directly attached FirebaseAuthGuard.
  it('classifies the flag-conditional GoGoLink preview as essential', () => {
    const handler = GolinkController.prototype.preview;
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(
      GoLinkPreviewSignInGuard,
    );
    expect(Reflect.getMetadata(TERMS_ACCESS_KEY, handler)).toBe('essential');
  });

  // #2511 — client reminder fail-open must not weaken money-path Terms
  // enforcement. Attribution mint and billing stay current_required.
  it('keeps attribution and billing on current_required Terms', () => {
    expect(Reflect.getMetadata(TERMS_ACCESS_KEY, InvolveController)).toBe(
      'current_required',
    );
    expect(Reflect.getMetadata(TERMS_ACCESS_KEY, AffiliateController)).toBe(
      'current_required',
    );
    expect(
      Reflect.getMetadata(TERMS_ACCESS_KEY, CustomerBillingController),
    ).toBe('current_required');
  });

  // In-app support chat stays reachable while new Terms are pending; the
  // "GoGoCash updates" feed requires current Terms like the rest of
  // /notifications.
  it('keeps support chat essential and the updates feed current_required', () => {
    expect(Reflect.getMetadata(TERMS_ACCESS_KEY, SupportChatController)).toBe(
      'essential',
    );
    expect(
      Reflect.getMetadata(TERMS_ACCESS_KEY, CampaignUpdatesController),
    ).toBe('current_required');
  });

  // Daily Rewards grants points: status and claim answer 428 until the member
  // accepts the latest Terms; the guest schedule preview has no session.
  it('keeps Daily Rewards on current_required Terms', () => {
    expect(Reflect.getMetadata(TERMS_ACCESS_KEY, DailyCheckinController)).toBe(
      'current_required',
    );
  });

  it('keeps the acceptance recovery endpoints essential', () => {
    expect(
      Reflect.getMetadata(
        TERMS_ACCESS_KEY,
        LegalDocumentController.prototype.acceptanceStatus,
      ),
    ).toBe('essential');
    expect(
      Reflect.getMetadata(
        TERMS_ACCESS_KEY,
        LegalDocumentController.prototype.accept,
      ),
    ).toBe('essential');
    expect(
      Reflect.getMetadata(
        TERMS_ACCESS_KEY,
        LegalDocumentController.prototype.decline,
      ),
    ).toBe('essential');
  });
});
