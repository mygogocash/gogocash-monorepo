import { Market, toMarket } from 'src/utils/market';

/**
 * #1890 — the single rule for filing a conversion row under a launch market,
 * shared by the ingest stamp (`ConversionIngestService`) and the historical
 * backfill (`scripts/backfill-conversion-market.ts`).
 *
 * It lives in its own module because those two must never disagree. If the
 * backfill were to fold a market-less account into TH while ingest left it
 * blank, the same account's old and new conversions would land in different
 * buckets — and the only symptom would be a ledger total that quietly stops
 * adding up.
 *
 * `undefined` means "do not write the field". That is NOT the same as TH:
 *
 * - an account with a market gets that market, canonicalised (`toMarket`
 *   uppercases and accepts the legacy full-country-name spellings);
 * - an account that carries no market — deleted, or created before the field
 *   existed — leaves the row UNMARKED, because the read side already folds a
 *   missing market into the TH view (`marketListFilterMatch`). Writing TH
 *   there would convert "unknown, displayed as home market" into an asserted
 *   fact about a legacy money row, which is exactly why the schema field has
 *   no Mongoose `default`.
 *
 * Note the asymmetry with `toMarket`, which never returns undefined: that is
 * the REGISTRATION canonicaliser, where falling back to TH is correct because
 * a user must end up in some market. A conversion row does not have to.
 */
export function conversionRowMarket(ownerMarket: unknown): Market | undefined {
  return typeof ownerMarket === 'string' && ownerMarket.trim()
    ? toMarket(ownerMarket)
    : undefined;
}
