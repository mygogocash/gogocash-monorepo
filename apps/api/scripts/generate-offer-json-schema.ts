import { writeFileSync } from 'node:fs';

import mongoose from 'mongoose';

import {
  OFFER_JSON_SCHEMA_FIXTURE,
  buildOfferJsonSchema,
  formatOfferJsonSchema,
} from '../src/offer/offer-json-schema';

/**
 * Regenerates apps/admin-api/src/w1/offer-schema.json from the compiled
 * OfferSchema (migration W1 S2b): the descriptor the Workers admin API reads
 * to print hydrated Offers as Nest does. Offline: no database. The
 * offer-json-schema.golden spec fails when the committed file is stale. After
 * regenerating, re-record apps/admin-api's landing-rails offers golden.
 */
function main(): void {
  const schema = buildOfferJsonSchema(
    (schema) => mongoose.model('OfferJsonSchemaProbe', schema).schema,
  );
  writeFileSync(OFFER_JSON_SCHEMA_FIXTURE, formatOfferJsonSchema(schema));
  process.stdout.write(
    `offer-json-schema: written (${schema.paths.length} paths, mongoose ${schema.mongoose})\n`,
  );
}

try {
  main();
} catch (error: unknown) {
  const code =
    error instanceof Error && /^[A-Z][A-Z0-9_]+( |$)/.test(error.message)
      ? error.message
      : 'UNEXPECTED_FAILURE';
  process.stderr.write(`offer-json-schema failed: ${code}\n`);
  process.exitCode = 1;
}
