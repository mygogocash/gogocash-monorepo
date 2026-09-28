import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { User } from 'src/user/schemas/user.schema';
import { CustomerBillingModule } from './customer-billing.module';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import {
  createGoGoPassBillingLedgerOptions,
  GOGOPASS_BILLING_LEDGER_OPTIONS,
} from './gogopass-billing-ledger.options';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import { GoGoPassReconciliationService } from './gogopass-reconciliation.service';
import { RevenueCatWebhookService } from './revenuecat-webhook.service';
import {
  REVENUECAT_ENTITLEMENT_PROVIDER,
  REVENUECAT_OPTIONS,
} from './revenuecat.types';
import { GoGoPassBillingEvent } from './schemas/gogopass-billing-ledger.schema';
import { RevenueCatWebhookInbox } from './schemas/revenuecat-webhook-inbox.schema';

describe('GoGoPass billing ledger wiring', () => {
  it('resolves the ledger, the reconciliation job and the webhook with the ledger injected', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        GoGoPassBillingLedgerService,
        GoGoPassReconciliationService,
        RevenueCatWebhookService,
        {
          provide: GOGOPASS_BILLING_LEDGER_OPTIONS,
          useFactory: () => createGoGoPassBillingLedgerOptions({}),
        },
        { provide: getModelToken(GoGoPassBillingEvent.name), useValue: {} },
        { provide: getModelToken(User.name), useValue: {} },
        { provide: getModelToken(Membership.name), useValue: {} },
        { provide: getModelToken(RevenueCatWebhookInbox.name), useValue: {} },
        { provide: CustomerEntitlementService, useValue: {} },
        { provide: GoGoPassIndexReadinessService, useValue: {} },
        { provide: OpsAlertService, useValue: {} },
        { provide: REVENUECAT_OPTIONS, useValue: { enabled: false } },
        { provide: REVENUECAT_ENTITLEMENT_PROVIDER, useValue: {} },
      ],
    }).compile();

    const ledger = moduleRef.get(GoGoPassBillingLedgerService);
    expect(ledger).toBeInstanceOf(GoGoPassBillingLedgerService);
    // The refund review alert (2+ refunds) needs the ops alerts injected; the
    // parameter is optional, so a lost provider would fail silently.
    expect((ledger as unknown as { opsAlerts?: unknown }).opsAlerts).toBe(
      moduleRef.get(OpsAlertService),
    );
    expect(moduleRef.get(GoGoPassReconciliationService)).toBeInstanceOf(
      GoGoPassReconciliationService,
    );
    const webhook = moduleRef.get(RevenueCatWebhookService);
    expect(
      (webhook as unknown as { billingLedger?: unknown }).billingLedger,
    ).toBe(ledger);
  });

  it('registers the ledger providers, the default-off options and the ops alerts in CustomerBillingModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      CustomerBillingModule,
    ) as unknown[];
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      CustomerBillingModule,
    ) as unknown[];

    expect(providers).toEqual(
      expect.arrayContaining([
        GoGoPassBillingLedgerService,
        GoGoPassReconciliationService,
        expect.objectContaining({
          provide: GOGOPASS_BILLING_LEDGER_OPTIONS,
          useFactory: createGoGoPassBillingLedgerOptions,
        }),
      ]),
    );
    expect(imports).toContain(OpsAlertModule);
  });
});
