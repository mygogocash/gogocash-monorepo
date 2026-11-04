import { getDomain } from 'tldts';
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
  // #1516 — FAIL CLOSED. An offer with no reviewed merchant domain authorizes
  // NOTHING at product level.
  //
  // This used to return `[offer.preview_url]` for non-accesstrade sources, and
  // that fallback was the whole bug. `preview_url` is partner-supplied and
  // nobody reviews it, so it became the de facto merchant authority for the
  // entire catalogue by accident: #1835 measured `merchant_domains` as absent on
  // all 262 offers, which meant all 187 mintable ones routed against one
  // uncurated field. It is also why the accesstrade exception existed — that
  // provider's preview_url held a run_tracking endpoint, not the advertiser, so
  // the code already refused to trust it there.
  //
  // Reviewed domains now exist on every mintable offer, so this branch is
  // unreachable for the live catalogue and changes nothing a member can see
  // today. It exists for what comes NEXT: a newly synced partner offer arrives
  // with no merchant_domains, and under the old behaviour it would silently
  // start authorizing product links against whatever host the partner supplied
  // — regenerating the exact class #1835 closed, one offer at a time. Returning
  // nothing makes that offer's product links fail visibly instead, which the
  // dashboard alert (#1836) and the Mintability badge (#1837) already surface.
  //
  // Scope of the refusal is deliberately narrow: `authorities` is only consulted
  // when the caller supplied a product URL, so a general click-out on an
  // unreviewed offer still mints normally. The exception is a network that tags
  // the member only through a landing page (AccessTrade, #3111): its general
  // click-out lands on the shop's home page from these authorities, so with
  // none it is refused rather than minted without the member tag.
  return { authorities: [], discarded, fellBack: true };
}

function normalizedHostname(value: string): string {
  return new URL(value).hostname.toLowerCase().replace(/^www\./, '');
}

/**
 * Short domains a merchant owns alongside its storefront, keyed by the
 * storefront's registrable domain.
 *
 * A share sheet hands the member a link on one of these rather than on the
 * storefront host, and a short domain is by construction not a suffix of the
 * storefront it points at — so the host test below can never accept one no
 * matter what the catalog stores in `preview_url`.
 *
 * This is a lookup, not a relaxation. An entry only adds hosts to an authority
 * the catalog already named for this offer, so it cannot make a merchant
 * reachable that the offer did not select, and it leaves the subdomain rules
 * below untouched. Extend it only for a domain confirmed to be merchant-owned.
 */
const MERCHANT_OWNED_ALIASES: ReadonlyMap<string, readonly string[]> = new Map([
  ['shopee.co.th', ['shp.ee']],
]);

/**
 * Every short domain in the alias table, for checks that refuse a share link on
 * one of them (#3054). The table stays the only list.
 */
export function merchantOwnedAliasHosts(): string[] {
  return [...MERCHANT_OWNED_ALIASES.values()].flat();
}

function isMerchantOwnedAlias(
  candidateHost: string,
  authorityHost: string,
): boolean {
  const registrable = getDomain(authorityHost, { allowPrivateDomains: true });
  if (!registrable) return false;
  return MERCHANT_OWNED_ALIASES.get(registrable)?.includes(candidateHost)
    ? true
    : false;
}

/**
 * A product host may equal or be a subdomain of the catalog-owned host.
 *
 * Moved here from the mint service (#3054) so the admin check on a saved Shop
 * now page applies this exact rule: a page that saves must also mint.
 */
export function belongsToAuthoritativeHost(
  candidate: string,
  authorities: readonly unknown[],
): boolean {
  const candidateHost = normalizedHostname(candidate);
  return authorities.some((authoritative) => {
    const safeAuthority = safeTrackingUrlOrNull(authoritative);
    if (!safeAuthority) return false;
    const authorityHost = normalizedHostname(safeAuthority);
    return (
      candidateHost === authorityHost ||
      candidateHost.endsWith(`.${authorityHost}`) ||
      isMerchantOwnedAlias(candidateHost, authorityHost)
    );
  });
}
