import {
  normalizeConsentPurpose,
  type ConsentPurpose,
} from '@gogocash/analytics-schema';

import type { RecordConsentDto } from 'src/pdpa/dto/record-consent.dto';

/** Narrow seam so the consent service stays free of a hard AnalyticsService import cycle. */
export interface ConsentAnalyticsCapture {
  capture(
    event: string,
    context: {
      userId?: string;
      distinctId: string;
      anonymousId: string;
      platform: 'api';
    },
    properties: Record<string, unknown>,
  ): Promise<unknown> | void;
}

export type ConsentAnalyticsEvent =
  | {
      name: 'consent_banner_shown';
      properties: { platform: 'api' };
    }
  | {
      name: 'consent_granted';
      properties: {
        purposes: ConsentPurpose[];
        method: string;
        consent_id: string;
        cross_border_ack: boolean;
      };
    }
  | {
      name: 'consent_denied';
      properties: {
        purposes_denied: ConsentPurpose[];
        method: string;
      };
    }
  | {
      name: 'consent_revoked';
      properties: {
        purposes_revoked: ConsentPurpose[];
      };
    };

function partitionOptionalPurposes(dto: RecordConsentDto): {
  granted: ConsentPurpose[];
  denied: ConsentPurpose[];
} {
  const granted: ConsentPurpose[] = [];
  const denied: ConsentPurpose[] = [];
  const seenGranted = new Set<ConsentPurpose>();
  const seenDenied = new Set<ConsentPurpose>();

  for (const purpose of dto.purposes ?? []) {
    const canonical = normalizeConsentPurpose(purpose.purposeCode);
    if (!canonical || canonical === 'essential') continue;
    if (purpose.granted === true) {
      if (!seenGranted.has(canonical)) {
        seenGranted.add(canonical);
        granted.push(canonical);
      }
      continue;
    }
    if (!seenDenied.has(canonical)) {
      seenDenied.add(canonical);
      denied.push(canonical);
    }
  }

  return { granted, denied };
}

/**
 * Pure resolve of PostHog consent events from a durable RecordConsentDto.
 * ACCOUNT_LINK is identity plumbing — never telemetry.
 */
export function resolveConsentAnalyticsEvents(
  dto: RecordConsentDto,
): ConsentAnalyticsEvent[] {
  if (dto.method === 'ACCOUNT_LINK') {
    return [];
  }

  const events: ConsentAnalyticsEvent[] = [];
  const { granted, denied } = partitionOptionalPurposes(dto);

  if (dto.method === 'IN_APP_ONBOARDING') {
    events.push({
      name: 'consent_banner_shown',
      properties: { platform: 'api' },
    });
  }

  if (granted.length > 0) {
    events.push({
      name: 'consent_granted',
      properties: {
        purposes: granted,
        method: dto.method,
        consent_id: dto.consentId,
        cross_border_ack: dto.method === 'IN_APP_ONBOARDING',
      },
    });
  }

  if (
    dto.method === 'IN_APP_ONBOARDING' &&
    granted.length === 0 &&
    denied.length > 0
  ) {
    events.push({
      name: 'consent_denied',
      properties: {
        purposes_denied: denied,
        method: dto.method,
      },
    });
  }

  if (dto.method === 'PRIVACY_CENTER' && denied.length > 0) {
    events.push({
      name: 'consent_revoked',
      properties: {
        purposes_revoked: denied,
      },
    });
  }

  return events;
}

/**
 * Emit consent analytics AFTER the append-only consent row is committed.
 * Fire-and-forget: analytics must not fail a consent write.
 */
export function emitConsentAnalyticsAfterCommit(
  analytics: ConsentAnalyticsCapture | undefined,
  dto: RecordConsentDto,
  userId?: string,
): void {
  if (!analytics) return;

  const events = resolveConsentAnalyticsEvents(dto);
  if (events.length === 0) return;

  const consentId = dto.consentId;
  const distinctId = userId || consentId;
  const context = {
    ...(userId ? { userId } : {}),
    distinctId,
    anonymousId: consentId,
    platform: 'api' as const,
  };

  for (const event of events) {
    // String-literal first args required by event-emitter-inventory.spec.ts
    switch (event.name) {
      case 'consent_banner_shown':
        void analytics.capture(
          'consent_banner_shown',
          context,
          event.properties,
        );
        break;
      case 'consent_granted':
        void analytics.capture('consent_granted', context, event.properties);
        break;
      case 'consent_denied':
        void analytics.capture('consent_denied', context, event.properties);
        break;
      case 'consent_revoked':
        void analytics.capture('consent_revoked', context, event.properties);
        break;
      default: {
        const _exhaustive: never = event;
        void _exhaustive;
      }
    }
  }
}
