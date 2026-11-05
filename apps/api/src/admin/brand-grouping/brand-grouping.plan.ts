/**
 * Grouping links into one Brand (#2875): the pure planning half.
 *
 * The planner reads the chosen links and the target Brand and says, before
 * anything is saved, what customers will see afterwards: the name Top Brands
 * and the cards show, the logo and cover, the countries the brand page covers,
 * and the main link (and so the rate) the brand page picks per country.
 *
 * Apply re-runs this planner on fresh reads and writes only what it returns,
 * so the preview an admin approved and the write can never disagree.
 *
 * Grouping only sets `brand_id` on the links (and, when picked, the Brand's
 * logo and cover). It never touches a link's countries, rates, Max cap or
 * tracking, and never goes through brand routes: a route write flips
 * `route_mode` and rewrites offer countries.
 *
 * A chosen link that already belongs to another brand moves (slice B): the
 * preview says "Move from <brand>" and what that brand loses (which link
 * becomes its main link per country, a country it no longer covers, or that
 * it is left with no links). The brand it leaves is never written or
 * deleted, so Undo puts it back exactly by moving the link back.
 */
import { createHash } from 'node:crypto';

import type { CategoryMediaAsset } from 'src/offer/schemas/category.schema';

import {
  brandCountries,
  brandPageMedia,
  programmeView,
  serving,
  type ProgrammeView,
} from '../brand-pages/brand-page.util';
import {
  mainsByCountry,
  type PageBrand,
  type PageOffer,
} from '../brand-pages/brand-pages.service';

export type GroupingOffer = PageOffer & {
  logo_asset?: CategoryMediaAsset;
  banner_asset?: CategoryMediaAsset;
};

export type GroupingBrand = PageBrand & {
  brand_slug?: string;
  disabled?: boolean;
  logo_asset?: CategoryMediaAsset;
  banner_asset?: CategoryMediaAsset;
};

export type GroupingTarget =
  | {
      kind: 'new';
      name: string;
      slug: string;
      /** A Brand already uses this slug; the admin should join it instead. */
      slugTakenBy: { _id: string; name: string } | null;
    }
  | {
      kind: 'existing';
      brand: GroupingBrand;
      /** Links already in the brand, before grouping. */
      members: GroupingOffer[];
    };

export type GroupingPlanInput = {
  /** ISO-2 market the admin is grouping in. */
  country: string;
  /** Chosen links that exist, in the order chosen. */
  offers: GroupingOffer[];
  /** Chosen ids with no link behind them. */
  missingIds: string[];
  target: GroupingTarget;
  /** The brands the chosen links belong to today (name and main links). */
  currentBrands: Map<string, GroupingBrand>;
  /** Every link of each of those brands, to say what a move leaves behind. */
  currentMembers?: Map<string, GroupingOffer[]>;
  /** Chosen links a brand route of their current brand points at. */
  routedLinkIds?: ReadonlySet<string>;
  /**
   * #5549: chosen links whose Involve duplicate row (the same campaign) is
   * in another brand; grouping one would split the campaign.
   */
  splitLinkIds?: ReadonlySet<string>;
  logoOfferId?: string;
  coverOfferId?: string;
};

export type ShownCard = { name: string; logo: string; cover: string };

export type GroupingLinkPreview = {
  offer_id: string;
  name: string;
  partner: string;
  state: ProgrammeView['state'];
  highest_rate: number | null;
  is_worldwide: boolean;
  countries: string[];
  top_brands: boolean;
  /** Already in the target brand: nothing changes for this link. */
  already_in_brand: boolean;
  /** The link moves out of this brand into the target (slice B). */
  move_from: { brand_id: string; brand_name: string } | null;
  before: ShownCard & { brand_id: string | null; brand_name: string | null };
  after: ShownCard;
};

export type GroupingMainLinkPreview = {
  country: string;
  offer_id: string | null;
  name: string | null;
  /** The rate the brand row shows: the main link's highest rate. */
  customer_rate: number | null;
  live_links: number;
  /** Two or more live links and no pick: an admin must choose on the brand page. */
  needs_choice: boolean;
};

export type MediaChoice = { offer_id: string; name: string; url: string };

type LinkRef = { offer_id: string; name: string };

/** A country of a brand that links leave, where its main link changes. */
export type SourceMainLinkChange = {
  country: string;
  before: LinkRef | null;
  after: LinkRef | null;
  /** The brand has no link in this country once the links leave. */
  country_left: boolean;
};

/** What a brand that chosen links move out of looks like afterwards. */
export type SourceBrandPreview = {
  brand_id: string;
  name: string;
  moving: LinkRef[];
  links_left: number;
  /** No links left; the brand is kept (grouping never deletes a brand). */
  becomes_empty: boolean;
  markets: { before: string[]; after: string[] };
  /** Only the countries whose main link changes. */
  main_links: SourceMainLinkChange[];
  /** The same, said in words for the preview. */
  consequences: string[];
};

export type GroupingMove = { offer_id: string; from_brand_id: string };

export type BrandMediaChange = {
  logo?: { url: string; asset?: CategoryMediaAsset };
  banner?: { url: string; asset?: CategoryMediaAsset };
};

export type BrandGroupingPreview = {
  country: string;
  brand: {
    _id: string | null;
    is_new: boolean;
    name: string;
    slug: string;
    logo: string;
    cover: string;
    logo_offer_id: string | null;
    cover_offer_id: string | null;
  };
  links: GroupingLinkPreview[];
  markets: { before: string[]; after: string[] };
  main_links: GroupingMainLinkPreview[];
  logo_choices: MediaChoice[];
  cover_choices: MediaChoice[];
  /** What grouping never changes, said plainly on the preview. */
  unchanged: string[];
  warnings: string[];
  /** Apply is refused while any is present. */
  blockers: string[];
  /** Brands the chosen links move out of, and what each loses. */
  sources: SourceBrandPreview[];
  /**
   * The new name is already a brand's: the admin can join that brand
   * instead, in any market, even one where it has no links yet.
   */
  join_brand: { _id: string; name: string } | null;
  /**
   * Fingerprint of what the admin approves: the writes, the resulting logo
   * and cover, and the main link and rate per country. Apply compares it.
   */
  plan_hash: string;
  /** Exactly what apply writes. */
  changes: {
    link_offer_ids: string[];
    /** The links in `link_offer_ids` that leave another brand. */
    moves: GroupingMove[];
    brand_media: BrandMediaChange;
  };
};

const UNCHANGED = [
  'Each link keeps its own countries, rates, Max cap and tracking; grouping only records which brand it belongs to.',
  'Brand routes and route mode are not touched.',
];

function idOf(value: { _id: unknown }): string {
  return String(value._id);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The logo and cover the app shows for this link on its own (no brand). */
function ownMedia(offer: GroupingOffer): { logo: string; cover: string } {
  const shown = brandPageMedia({}, offer);
  return { logo: shown.logo, cover: shown.cover };
}

function linkName(offer: GroupingOffer): string {
  return (
    text(offer.offer_name_display) || text(offer.offer_name) || idOf(offer)
  );
}

/** What customers see for a link under `brand` (or on its own). */
function shownCard(
  offer: GroupingOffer,
  brand: GroupingBrand | undefined,
): ShownCard {
  const media = brandPageMedia(brand ?? {}, offer);
  return {
    name: text(brand?.brand_name) || linkName(offer),
    logo: media.logo,
    cover: media.cover,
  };
}

/** The durable asset proof travels only when it describes the same image. */
function assetFor(
  asset: CategoryMediaAsset | undefined,
  url: string,
): CategoryMediaAsset | undefined {
  return asset && text(asset.url) === url ? asset : undefined;
}

/** A link's brand_id can outlive its brand (a brand removed by hand). */
const MISSING_BRAND = 'a brand that no longer exists';

function sourceName(brand: GroupingBrand | undefined): string {
  if (!brand) return MISSING_BRAND;
  return text(brand.brand_name) || 'another brand';
}

function linkRef(views: readonly ProgrammeView[], id: string): LinkRef {
  return {
    offer_id: id,
    name: views.find((v) => v.offer_id === id)?.name ?? id,
  };
}

/**
 * For each brand the chosen links leave: its links, countries and main link
 * per country before and after, and what changes said in words. The main
 * link is worked out exactly as the brand page does (its saved pick while
 * that link is live and still in the brand, else its only live link).
 */
function sourcePreviews(
  input: GroupingPlanInput,
  moves: readonly GroupingMove[],
  chosen: ReadonlyMap<string, ProgrammeView>,
): SourceBrandPreview[] {
  const bySource = new Map<string, string[]>();
  for (const move of moves) {
    bySource.set(move.from_brand_id, [
      ...(bySource.get(move.from_brand_id) ?? []),
      move.offer_id,
    ]);
  }
  return [...bySource].map(([brandId, movingIds]) => {
    const brand = input.currentBrands.get(brandId);
    const name = sourceName(brand);
    const members = input.currentMembers?.get(brandId) ?? [];
    const leaving = new Set(movingIds);
    const before = members.map((o) => programmeView(o));
    const after = before.filter((v) => !leaving.has(v.offer_id));
    const marketsBefore = brandCountries(before);
    const marketsAfter = brandCountries(after);
    const becomesEmpty = after.length === 0;
    const shape = {
      brand_id: brandId,
      name,
      moving: movingIds.map((id) => ({
        offer_id: id,
        name: chosen.get(id)?.name ?? id,
      })),
      links_left: after.length,
      becomes_empty: becomesEmpty,
      markets: { before: marketsBefore, after: marketsAfter },
    };
    if (!brand) {
      // Nothing to lose: no brand page, main link or route reads it.
      return {
        ...shape,
        main_links: [],
        consequences: ['That brand no longer exists, so nothing else changes.'],
      };
    }

    const mainsBefore = mainsByCountry(brand, before, marketsBefore);
    const mainsAfter = mainsByCountry(brand, after, marketsAfter);
    const mainLinks: SourceMainLinkChange[] = [];
    const consequences: string[] = [];
    for (const country of marketsBefore) {
      const left = !marketsAfter.includes(country);
      const was = mainsBefore.get(country) ?? null;
      const now = left ? null : (mainsAfter.get(country) ?? null);
      if (!left && was === now) continue;
      mainLinks.push({
        country,
        before: was ? linkRef(before, was) : null,
        after: now ? linkRef(after, now) : null,
        country_left: left,
      });
      if (becomesEmpty) continue;
      if (left) {
        consequences.push(`${name} will have no link in ${country} any more.`);
      } else if (now) {
        consequences.push(
          `${linkRef(after, now).name} becomes ${name}'s main link in ${country}.`,
        );
      } else {
        const live = serving(after, country).filter((v) => v.state === 'live');
        consequences.push(
          live.length > 1
            ? `${name} loses its main link in ${country}. Pick one on its brand page.`
            : `${name} will have no live link in ${country}.`,
        );
      }
    }
    const deleted = brand.disabled === true;
    if (becomesEmpty) {
      consequences.push(
        deleted
          ? `${name} will have no links left.`
          : `${name} will have no links left. The brand is kept, not deleted.`,
      );
    }
    if (deleted) {
      // Undo never puts a link back into a deleted brand: customers would
      // stop seeing it.
      consequences.push(
        `${name} is deleted, so Undo will not put links back into it.`,
      );
    }
    return { ...shape, main_links: mainLinks, consequences };
  });
}

export function slugifyBrandName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

export function planBrandGrouping(
  input: GroupingPlanInput,
): BrandGroupingPreview {
  const { country, offers, target } = input;
  const blockers: string[] = [];
  const warnings: string[] = [];

  for (const id of input.missingIds) {
    blockers.push(`Link ${id} was not found.`);
  }

  const targetId = target.kind === 'existing' ? idOf(target.brand) : null;
  const targetName =
    target.kind === 'existing' ? text(target.brand.brand_name) : target.name;

  if (target.kind === 'new') {
    if (!target.name) blockers.push('Give the new brand a name.');
    else if (!target.slug) {
      blockers.push('The brand name needs at least one letter or number.');
    } else if (target.slugTakenBy) {
      blockers.push(
        `A brand called "${target.slugTakenBy.name}" already exists. Join that brand instead of creating a second one.`,
      );
    }
  } else if (target.brand.disabled === true) {
    blockers.push(
      `${targetName || 'That brand'} is switched off. Switch it on before adding links.`,
    );
  }

  const views = new Map(offers.map((o) => [idOf(o), programmeView(o)]));
  const toLink: string[] = [];
  const moves: GroupingMove[] = [];
  for (const offer of offers) {
    const id = idOf(offer);
    const view = views.get(id)!;
    const current = offer.brand_id ? String(offer.brand_id) : null;
    if (current && current === targetId) continue;
    if (!view.is_worldwide && !view.countries.includes(country)) {
      blockers.push(`${view.name} does not work in ${country}.`);
      continue;
    }
    if (input.splitLinkIds?.has(id)) {
      blockers.push(
        `${view.name}: another row of the same Involve campaign is in another brand. Choose that row too, or group this one into that brand.`,
      );
      continue;
    }
    if (current) {
      // A route of its brand sends customers to this link: moving it would
      // leave that brand routing to another brand's link.
      if (input.routedLinkIds?.has(id)) {
        const from = sourceName(input.currentBrands.get(current));
        blockers.push(
          `${view.name} is a brand route of ${from}. Remove that route on ${from} first.`,
        );
        continue;
      }
      moves.push({ offer_id: id, from_brand_id: current });
    }
    toLink.push(id);
  }

  const members = target.kind === 'existing' ? target.members : [];
  const memberIds = new Set(members.map(idOf));
  const after = [
    ...members,
    ...offers.filter(
      (o) => toLink.includes(idOf(o)) && !memberIds.has(idOf(o)),
    ),
  ];
  if (!toLink.length && !blockers.length) {
    blockers.push('Every chosen link is already in this brand.');
  }
  if (target.kind === 'new' && after.length < 2 && !blockers.length) {
    blockers.push('Pick at least two links to make a brand.');
  }

  // Logo and cover: one existing image of a chosen link becomes the brand's.
  const choices = (pick: 'logo' | 'cover'): MediaChoice[] =>
    offers
      .map((o) => ({
        offer_id: idOf(o),
        name: views.get(idOf(o))!.name,
        url: ownMedia(o)[pick],
      }))
      .filter((c) => c.url);
  const logoChoices = choices('logo');
  const coverChoices = choices('cover');
  const brandHas = (pick: 'logo' | 'cover') =>
    target.kind === 'existing' &&
    Boolean(
      pick === 'logo'
        ? brandPageMedia(target.brand, undefined).logo_is_brand
        : brandPageMedia(target.brand, undefined).cover_is_brand,
    );

  const resolvePick = (
    pick: 'logo' | 'cover',
    requested: string | undefined,
    list: MediaChoice[],
  ): MediaChoice | null => {
    if (requested) {
      if (!offers.some((o) => idOf(o) === requested)) {
        blockers.push(`The ${pick} must come from one of the chosen links.`);
        return null;
      }
      const found = list.find((c) => c.offer_id === requested);
      if (!found) {
        blockers.push(
          `That link has no ${pick} the app can show. Pick another link's ${pick}.`,
        );
        return null;
      }
      return found;
    }
    // A brand that already has its own image keeps it unless one is picked.
    if (brandHas(pick)) return null;
    return list[0] ?? null;
  };
  const logoPick = resolvePick('logo', input.logoOfferId, logoChoices);
  const coverPick = resolvePick('cover', input.coverOfferId, coverChoices);

  const media: BrandMediaChange = {};
  if (logoPick) {
    const source = offers.find((o) => idOf(o) === logoPick.offer_id)!;
    media.logo = {
      url: logoPick.url,
      asset: assetFor(source.logo_asset, logoPick.url),
    };
  }
  if (coverPick) {
    const source = offers.find((o) => idOf(o) === coverPick.offer_id)!;
    media.banner = {
      url: coverPick.url,
      asset: assetFor(source.banner_asset, coverPick.url),
    };
  }
  if (!logoPick && !brandHas('logo')) {
    warnings.push(
      'None of the chosen links has a logo the app can show, so the brand will have no logo of its own yet.',
    );
  }
  if (!coverPick && !brandHas('cover')) {
    warnings.push(
      'None of the chosen links has a cover the app can show, so the brand will have no cover of its own yet.',
    );
  }

  const brandBefore: GroupingBrand | undefined =
    target.kind === 'existing' ? target.brand : undefined;
  const brandAfter: GroupingBrand = {
    ...(brandBefore ?? ({} as GroupingBrand)),
    brand_name: targetName,
    ...(media.logo
      ? { logo: media.logo.url, logo_asset: media.logo.asset }
      : {}),
    ...(media.banner
      ? { banner: media.banner.url, banner_asset: media.banner.asset }
      : {}),
  };
  const brandShown = brandPageMedia(brandAfter, undefined);

  const links: GroupingLinkPreview[] = offers.map((offer) => {
    const id = idOf(offer);
    const view = views.get(id)!;
    const current = offer.brand_id ? String(offer.brand_id) : null;
    const currentBrand = current ? input.currentBrands.get(current) : undefined;
    const joins = toLink.includes(id);
    const moveFrom =
      current && current !== targetId && joins
        ? { brand_id: current, brand_name: sourceName(currentBrand) }
        : null;
    return {
      offer_id: id,
      name: view.name,
      partner: view.partner,
      state: view.state,
      highest_rate: view.highest_rate,
      is_worldwide: view.is_worldwide,
      countries: view.countries,
      top_brands: offer.extra_store === true,
      already_in_brand: Boolean(current && current === targetId),
      move_from: moveFrom,
      before: {
        ...shownCard(offer, currentBrand),
        brand_id: current,
        brand_name: currentBrand ? text(currentBrand.brand_name) : null,
      },
      after:
        joins || (current && current === targetId)
          ? shownCard(offer, brandAfter)
          : shownCard(offer, currentBrand),
    };
  });

  const nameChanges = links.filter(
    (l) => !l.already_in_brand && l.before.name !== l.after.name,
  );
  if (nameChanges.some((l) => l.top_brands)) {
    warnings.push(
      `Top Brands will show "${targetName}" instead of the link's own name.`,
    );
  }
  if (links.some((l) => toLink.includes(l.offer_id) && l.state !== 'live')) {
    warnings.push(
      'Some chosen links are not live. They join the brand but customers do not see them until they are switched on.',
    );
  }
  if (links.some((l) => toLink.includes(l.offer_id) && l.is_worldwide)) {
    warnings.push(
      'A worldwide link works in every market, so the brand page gets a tab for every market.',
    );
  }

  const viewsBefore = members.map((o) => programmeView(o));
  const viewsAfter = after.map((o) => programmeView(o));
  const marketsAfter = brandCountries(viewsAfter);
  const mains = mainsByCountry(
    (brandBefore ?? { main_links: [] }) as PageBrand,
    viewsAfter,
    marketsAfter,
  );
  const mainLinks: GroupingMainLinkPreview[] = marketsAfter.map((c) => {
    const here = serving(viewsAfter, c);
    const live = here.filter((v) => v.state === 'live');
    const mainId = mains.get(c) ?? null;
    const main = mainId ? viewsAfter.find((v) => v.offer_id === mainId) : null;
    return {
      country: c,
      offer_id: mainId,
      name: main?.name ?? null,
      customer_rate: main?.highest_rate ?? null,
      live_links: live.length,
      needs_choice: !mainId && live.length > 1,
    };
  });
  if (mainLinks.some((m) => m.needs_choice)) {
    warnings.push(
      'Some countries have two or more live links and no main link yet. Pick one on the brand page after grouping.',
    );
  }

  const sources = sourcePreviews(input, moves, views);

  const changes = {
    link_offer_ids: blockers.length ? [] : toLink,
    moves: blockers.length ? [] : moves,
    brand_media: blockers.length ? {} : media,
  };
  const planHash = createHash('sha256')
    .update(
      JSON.stringify({
        links: changes.link_offer_ids,
        logo: media.logo?.url ?? null,
        banner: media.banner?.url ?? null,
        shown: [brandShown.logo, brandShown.cover, targetName],
        mains: mainLinks.map((m) => [m.country, m.offer_id, m.customer_rate]),
        // What the admin approved for the brands the links leave.
        moves: changes.moves.map((m) => [m.offer_id, m.from_brand_id]),
        sources: sources.map((s) => [
          s.brand_id,
          s.links_left,
          s.markets.after,
          s.main_links.map((m) => [m.country, m.after?.offer_id ?? null]),
        ]),
      }),
    )
    .digest('hex');

  return {
    country,
    brand: {
      _id: targetId,
      is_new: target.kind === 'new',
      name: targetName,
      slug:
        target.kind === 'new'
          ? target.slug
          : text(target.brand.brand_slug) || slugifyBrandName(targetName),
      logo: brandShown.logo,
      cover: brandShown.cover,
      logo_offer_id: logoPick?.offer_id ?? null,
      cover_offer_id: coverPick?.offer_id ?? null,
    },
    links,
    markets: { before: brandCountries(viewsBefore), after: marketsAfter },
    main_links: mainLinks,
    logo_choices: logoChoices,
    cover_choices: coverChoices,
    unchanged: UNCHANGED,
    warnings,
    blockers,
    sources,
    join_brand: target.kind === 'new' ? target.slugTakenBy : null,
    plan_hash: planHash,
    changes,
  };
}
