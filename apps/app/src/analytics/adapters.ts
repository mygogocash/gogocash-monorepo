import type { EventDestination } from "@gogocash/analytics-schema";

export interface AnalyticsDestinationAdapter {
  name: EventDestination;
  track: (event: string, properties: Record<string, unknown>) => void;
  /** PostHog Error Tracking path — prefer SDK captureException over bus $exception. */
  captureException?: (
    error: unknown,
    context?: Record<string, unknown>,
  ) => void;
  identify?: (distinctId: string, traits?: Record<string, unknown>) => void;
  reset?: () => void;
}

const registeredAdapters: Map<EventDestination, AnalyticsDestinationAdapter> =
  new Map();

export function registerAnalyticsAdapter(
  adapter: AnalyticsDestinationAdapter,
): void {
  registeredAdapters.set(adapter.name, adapter);
}

export function unregisterAnalyticsAdapter(name: EventDestination): void {
  registeredAdapters.delete(name);
}

export function getRegisteredAnalyticsAdapters(): IterableIterator<AnalyticsDestinationAdapter> {
  return registeredAdapters.values();
}

export function getRegisteredAnalyticsAdapter(
  name: EventDestination,
): AnalyticsDestinationAdapter | undefined {
  return registeredAdapters.get(name);
}
