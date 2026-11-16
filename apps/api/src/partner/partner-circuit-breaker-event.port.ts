import type { PartnerCircuitBreakerEvent } from './schemas/partner-circuit-breaker-event.schema';

/**
 * The circuit breaker's port of the data-access layer (Neon move, S1.5,
 * #6395). `PartnerCircuitBreakerService` writes its trip rows only through it;
 * `MongoPartnerCircuitBreakerEventAdapter` is the MongoDB side, and every
 * adapter runs the shared contract in
 * `partner-circuit-breaker-event.port.contract.ts`.
 */
export type PartnerCircuitBreakerEventRow = Pick<
  PartnerCircuitBreakerEvent,
  | 'partner_key'
  | 'action_key'
  | 'reason'
  | 'day_utc'
  | 'attempted_points'
  | 'cap_points'
  | 'detail'
>;

export abstract class PartnerCircuitBreakerEventPort {
  /**
   * Adds one trip row and returns its id as a string. Any failure throws:
   * the service decides what a lost row means.
   */
  abstract insert(row: PartnerCircuitBreakerEventRow): Promise<string>;
}
