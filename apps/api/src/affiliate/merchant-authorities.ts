import { Offer } from 'src/offer/schemas/offer.schema';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

import { CreateTrackingLinkDto } from './dto/create-tracking-link.dto';

/*
 * Extracted from `affiliate-tracking.service.ts` so it can be shared without loading that
 * service.
 *
 * #1835 needed this from `offer/mintability.ts`, which is a pure module the admin offer list
 * calls per row. Importing the service to reach one pure function would have pulled a Nest
 * `@Injectable`, its Mongoose models and the provider registry into that path — a lot of
 * module graph for a string check, and a load-order hazard for every suite that touches the
 * offer list.
 *
 * The function itself is unchanged. The service still owns the mint; this owns the rule about
 * which hosts a product URL may belong to, which both the mint and the admin badge must read
 * from ONE place or they will disagree.
 */
/**
 * The hosts a caller-supplied product URL may belong to, AND which configured
 * entries were thrown away getting there.
 *
 * `discarded` exists because the drop used to be silent. A TikTok Shop click-out
 * failed in production on 2026-08-07 with "deeplink host does not match the
 * selected merchant", and answering "which field is wrong?" took a code
 * excavation: an entry that fails the character class below vanishes, so an offer
 * listing several hosts can behave as if it lists none, and fall through to
 * `preview_url` alone. The operator sees a configured offer; the member sees a
 * Shop Now button that never works.
 *
 * The validation itself is unchanged — only its outcome is now reportable.
 */
export function reviewedMerchantAuthorities(
  source: CreateTrackingLinkDto['source'],
  offer: Pick<Offer, 'merchant_domains' | 'preview_url'>,
): { authorities: string[]; discarded: string[]; fellBack: boolean } {
  const discarded: string[] = [];
  // `unknown`, not `string[]`, on purpose: offers are read with `.lean()`, which
  // does no schema casting, so this is raw BSON and the declared type is a
  // promise the database does not keep. The per-element `typeof` check below
  // already assumed that; this makes the container itself honest too.
  const raw: unknown = offer.merchant_domains;
  // A present-but-not-an-array value was the one shape this function could not
  // report: `Array.isArray` was false, the parsing branch was skipped whole, and
  // the offer fell through to preview_url with `discarded` empty — the silent
  // drop this function exists to end. Absent stays silent, because most offers
  // legitimately configure no domains and warning on those would fire on every
  // mint of every one of them and bury the signal.
  //
  // No in-app path writes a scalar here: the admin DTO takes a comma/newline
  // string and the controller splits it before the service sees it, and
  // `@Prop({ type: [String] })` makes Mongoose cast one on any model write. It
  // arrives from outside — a raw-driver write, a manual edit, a legacy document,
  // or the other stack sharing this database. That is the argument for naming it
  // rather than against: nothing in this service can explain the shape, so an
  // operator staring at a 400 has no other way to find it.
  if (raw != null && !Array.isArray(raw)) {
    discarded.push(`(not an array: ${typeof raw})`);
  }
  const configured = Array.isArray(raw)
    ? raw.flatMap((value: unknown) => {
        if (typeof value !== 'string') {
          discarded.push(String(value));
          return [];
        }
        const domain = value
          .trim()
          .toLowerCase()
          .replace(/^www\./, '');
        if (!/^[a-z0-9.-]+$/.test(domain) || domain.includes('..')) {
          discarded.push(value);
          return [];
        }
        const authority = safeTrackingUrlOrNull(`https://${domain}`);
        if (!authority) {
          discarded.push(value);
          return [];
        }
        return [authority];
      })
    : [];
  if (configured.length > 0) {
    return { authorities: configured, discarded, fellBack: false };
  }
  // `fellBack` is reported rather than left for the caller to re-derive. It used
  // to compare `discarded.length` against `offer.merchant_domains?.length`,
  // which is the STRING length for a scalar ('tiktok.com' → 10, never 1) — so a
  // malformed container scored as a harmless partial drop and was logged at
  // debug, invisible in production, which is the opposite of what it needs.
  //
  // Accesstrade preview_url historically held its run_tracking endpoint, not
  // the advertiser. Never trust that provider host as a merchant authority.
  return {
    authorities: source === 'accesstrade' ? [] : [offer.preview_url],
    discarded,
    fellBack: true,
  };
}
