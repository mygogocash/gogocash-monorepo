import { SetMetadata } from '@nestjs/common';

/**
 * Marks a handler that verifies a provider signature over the exact request
 * bytes (`req.rawBody`). The route inventory reports it as `raw_body`, and the
 * migration cutover's inbound hold must store such requests byte-exact
 * (#3039, plan §9.1). raw-body-routes.sweep.spec.ts keeps the mark in sync
 * with the handlers that read the raw body.
 */
export const RAW_BODY_ROUTE_KEY = 'gogocash:consumes-raw-body';

export const ConsumesRawBody = () => SetMetadata(RAW_BODY_ROUTE_KEY, true);
