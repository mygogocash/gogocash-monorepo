import {
  auditBrandLinkage,
  type BrandLinkageAudit,
  type CanonicalBrandLinkageBrand,
  type LegacyBrandLinkageOffer,
} from './brand-linkage-audit.ts';

/**
 * An operator-reviewed mapping for an ambiguous legacy Offer. It deliberately
 * accepts only an existing Brand ID: canonical name, copy, categories, and R2
 * media are created through the Brand-first admin workflow, never derived from
 * a partner payload during migration.
 */
export type ReviewedBrandLinkageMapping = {
  offerId: string;
  brandId: string;
};

export type ReviewedBrandLinkageMappingFile = {
  version: 1;
  mappings: ReviewedBrandLinkageMapping[];
};

export type RolloutLinkageOffer = LegacyBrandLinkageOffer & {
  countries?: string | null;
  disabled?: boolean;
  status?: 'pending_review' | 'approved' | 'rejected' | null;
  partnerAvailability?: 'unknown' | 'available' | 'unavailable' | null;
};

export type BrandLinkageAssignment = {
  offerId: string;
  brandId: string;
  origin: 'auto' | 'reviewed';
};

export type BrandLinkageRolloutPlan = {
  audit: BrandLinkageAudit;
  assignments: BrandLinkageAssignment[];
  /** Includes pre-existing links as well as assignments made by this rollout. */
  brandByOffer: Map<string, string>;
};

export type TopBrandEntrySnapshot = {
  offerId: string;
  brandId?: string;
  [key: string]: unknown;
};

export type TopBrandConfigSnapshot = {
  id: string;
  brands?: TopBrandEntrySnapshot[];
  brandsDesktop?: TopBrandEntrySnapshot[];
  brandsMobile?: TopBrandEntrySnapshot[];
};

export type ActiveBrandIntegration = {
  offerId: string;
  countries?: string | null;
};

export type BrandLinkageRolloutPort<Session> = {
  withTransaction<T>(work: (session: Session) => Promise<T>): Promise<T>;
  ensureActiveBrand(brandId: string, session: Session): Promise<void>;
  linkOffer(
    offerId: string,
    brandId: string,
    session: Session,
  ): Promise<'linked' | 'already-linked'>;
  listActiveBrandIntegrations(
    brandId: string,
    session: Session,
  ): Promise<ActiveBrandIntegration[]>;
  /** Must preserve an existing admin route rather than overwriting priority. */
  upsertInitialRoute(
    brandId: string,
    integrationId: string,
    country: string,
    session: Session,
  ): Promise<void>;
  setRoutePriorityMode(brandId: string, session: Session): Promise<void>;
  loadTopBrandConfig(session: Session): Promise<TopBrandConfigSnapshot | null>;
  saveTopBrandConfig(
    config: TopBrandConfigSnapshot,
    session: Session,
  ): Promise<void>;
};

export type BrandLinkageRolloutStats = {
  brandsProcessed: number;
  offersLinked: number;
  offersAlreadyLinked: number;
  initialRoutesEnsured: number;
  brandsMovedToRoutePriority: number;
  topBrandEntriesEnriched: number;
};

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value.trim();
}

/** Strictly parse untrusted JSON before it becomes a production mapping. */
export function parseReviewedBrandLinkageMapping(
  value: unknown,
): ReviewedBrandLinkageMappingFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Mapping file must be a JSON object.');
  }
  const file = value as Record<string, unknown>;
  if (file.version !== 1) {
    throw new Error('Mapping file version must be 1.');
  }
  if (!Array.isArray(file.mappings)) {
    throw new Error('Mapping file must contain a mappings array.');
  }
  const seen = new Set<string>();
  const mappings = file.mappings.map((value, index) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`mappings[${index}] must be an object.`);
    }
    const row = value as Record<string, unknown>;
    const offerId = nonEmptyString(row.offerId, `mappings[${index}].offerId`);
    const brandId = nonEmptyString(row.brandId, `mappings[${index}].brandId`);
    if (seen.has(offerId)) {
      throw new Error(`Mapping file repeats offerId ${offerId}.`);
    }
    seen.add(offerId);
    return { offerId, brandId };
  });
  return { version: 1, mappings };
}

/**
 * Legacy Offers store routes as comma-separated text. Protect the one known
 * comma-containing country label while turning the old representation into
 * initial BrandRoute records.
 */
export function legacyRouteCountries(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  const protectedKorea = value.replace(
    /korea\s*,\s*republic\s+of/gi,
    'Korea Republic of',
  );
  return [
    ...new Set(
      protectedKorea
        .split(',')
        .map((country) => country.trim())
        .filter(Boolean)
        .map((country) =>
          country.toLowerCase() === 'korea republic of'
            ? 'Korea, Republic of'
            : country,
        ),
    ),
  ];
}

/**
 * Combine unambiguous audit proposals with explicit human mappings. Every
 * review row must be covered; partner display names are never used as a key.
 */
export function planBrandLinkageRollout(
  offers: RolloutLinkageOffer[],
  brands: CanonicalBrandLinkageBrand[],
  mappingFile: ReviewedBrandLinkageMappingFile,
): BrandLinkageRolloutPlan {
  const audit = auditBrandLinkage(offers, brands);
  const offersById = new Map(offers.map((offer) => [offer.id, offer]));
  const brandsById = new Set(brands.map((brand) => brand.id));
  const reviewedByOffer = new Map(
    mappingFile.mappings.map((mapping) => [mapping.offerId, mapping]),
  );
  const assignmentsByOffer = new Map<string, BrandLinkageAssignment>();
  const problems: string[] = [];

  for (const proposal of audit.autoLink) {
    assignmentsByOffer.set(proposal.offerId, {
      offerId: proposal.offerId,
      brandId: proposal.brandId,
      origin: 'auto',
    });
  }

  for (const mapping of mappingFile.mappings) {
    const offer = offersById.get(mapping.offerId);
    if (!offer) {
      problems.push(`mapping references unknown offer ${mapping.offerId}`);
      continue;
    }
    if (!brandsById.has(mapping.brandId)) {
      problems.push(
        `mapping for offer ${mapping.offerId} references missing Brand ${mapping.brandId}`,
      );
      continue;
    }
    if (offer.brandId && offer.brandId !== mapping.brandId) {
      problems.push(
        `offer ${mapping.offerId} is already linked to a different Brand`,
      );
      continue;
    }
    const automatic = assignmentsByOffer.get(mapping.offerId);
    if (automatic && automatic.brandId !== mapping.brandId) {
      problems.push(
        `mapping for offer ${mapping.offerId} conflicts with its unambiguous audit proposal`,
      );
      continue;
    }
    assignmentsByOffer.set(mapping.offerId, {
      offerId: mapping.offerId,
      brandId: mapping.brandId,
      origin: automatic ? 'auto' : 'reviewed',
    });
  }

  const unmappedReview = audit.review.filter(
    (candidate) => !reviewedByOffer.has(candidate.offerId),
  );
  if (unmappedReview.length > 0) {
    problems.push(
      `review mapping is required for ${unmappedReview.length} ambiguous offer(s): ${unmappedReview
        .map((candidate) => candidate.offerId)
        .join(', ')}`,
    );
  }
  if (problems.length > 0) {
    throw new Error(`Brand linkage mapping rejected: ${problems.join('; ')}.`);
  }

  const brandByOffer = new Map<string, string>();
  for (const offer of offers) {
    if (offer.brandId) brandByOffer.set(offer.id, offer.brandId);
  }
  for (const assignment of assignmentsByOffer.values()) {
    brandByOffer.set(assignment.offerId, assignment.brandId);
  }

  return {
    audit,
    assignments: [...assignmentsByOffer.values()].sort((left, right) =>
      left.offerId.localeCompare(right.offerId),
    ),
    brandByOffer,
  };
}

/**
 * Enrich Top Brand entries without changing their compatibility offerId,
 * cashback field, device-specific arrays, or saved order.
 */
export function attachCanonicalTopBrandIds(
  config: TopBrandConfigSnapshot,
  brandByOffer: ReadonlyMap<string, string>,
): {
  config: TopBrandConfigSnapshot;
  changed: boolean;
  entriesEnriched: number;
} {
  let changed = false;
  let entriesEnriched = 0;
  const enrich = (entries: TopBrandEntrySnapshot[] | undefined) => {
    if (!entries) return undefined;
    return entries.map((entry) => {
      const brandId = brandByOffer.get(String(entry.offerId));
      if (!brandId) return { ...entry };
      if (entry.brandId && entry.brandId !== brandId) {
        throw new Error(
          `Top Brand offer ${entry.offerId} already points to a different Brand.`,
        );
      }
      if (entry.brandId === brandId) return { ...entry };
      changed = true;
      entriesEnriched += 1;
      return { ...entry, brandId };
    });
  };
  return {
    config: {
      ...config,
      ...(config.brands ? { brands: enrich(config.brands) } : {}),
      ...(config.brandsDesktop
        ? { brandsDesktop: enrich(config.brandsDesktop) }
        : {}),
      ...(config.brandsMobile
        ? { brandsMobile: enrich(config.brandsMobile) }
        : {}),
    },
    changed,
    entriesEnriched,
  };
}

function retryableTransaction(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as {
    code?: unknown;
    hasErrorLabel?: (label: string) => boolean;
  };
  return (
    value.code === 11000 ||
    Boolean(value.hasErrorLabel?.('TransientTransactionError')) ||
    Boolean(value.hasErrorLabel?.('UnknownTransactionCommitResult'))
  );
}

async function transactionWithRetry<Session, T>(
  port: BrandLinkageRolloutPort<Session>,
  work: (session: Session) => Promise<T>,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      return await port.withTransaction(work);
    } catch (error) {
      lastError = error;
      if (!retryableTransaction(error) || attempt === 4) throw error;
    }
  }
  throw lastError;
}

/**
 * Apply a reviewed plan. Each Brand gets a transaction containing its Offer
 * links, full active route coverage, and route-priority switch. The independent
 * Top Brand transaction only enriches canonical IDs and is idempotent.
 */
export async function applyBrandLinkageRollout<Session>(
  port: BrandLinkageRolloutPort<Session>,
  plan: BrandLinkageRolloutPlan,
): Promise<BrandLinkageRolloutStats> {
  const byBrand = new Map<string, BrandLinkageAssignment[]>();
  for (const assignment of plan.assignments) {
    const rows = byBrand.get(assignment.brandId) ?? [];
    rows.push(assignment);
    byBrand.set(assignment.brandId, rows);
  }

  const stats: BrandLinkageRolloutStats = {
    brandsProcessed: 0,
    offersLinked: 0,
    offersAlreadyLinked: 0,
    initialRoutesEnsured: 0,
    brandsMovedToRoutePriority: 0,
    topBrandEntriesEnriched: 0,
  };

  for (const [brandId, assignments] of [...byBrand.entries()].sort(
    ([left], [right]) => left.localeCompare(right),
  )) {
    const result = await transactionWithRetry(port, async (session) => {
      await port.ensureActiveBrand(brandId, session);
      let linked = 0;
      let alreadyLinked = 0;
      for (const assignment of assignments) {
        const outcome = await port.linkOffer(
          assignment.offerId,
          brandId,
          session,
        );
        if (outcome === 'linked') linked += 1;
        else alreadyLinked += 1;
      }

      const active = await port.listActiveBrandIntegrations(brandId, session);
      let routes = 0;
      for (const integration of active) {
        const countries = legacyRouteCountries(integration.countries);
        if (countries.length === 0) {
          throw new Error(
            `Active integration ${integration.offerId} has no routeable country coverage.`,
          );
        }
        for (const country of countries) {
          await port.upsertInitialRoute(
            brandId,
            integration.offerId,
            country,
            session,
          );
          routes += 1;
        }
      }
      if (routes > 0) await port.setRoutePriorityMode(brandId, session);
      return {
        linked,
        alreadyLinked,
        routes,
        movedToRoutePriority: routes > 0,
      };
    });
    stats.brandsProcessed += 1;
    stats.offersLinked += result.linked;
    stats.offersAlreadyLinked += result.alreadyLinked;
    stats.initialRoutesEnsured += result.routes;
    if (result.movedToRoutePriority) stats.brandsMovedToRoutePriority += 1;
  }

  const topBrandResult = await transactionWithRetry(port, async (session) => {
    const config = await port.loadTopBrandConfig(session);
    if (!config) return 0;
    const enriched = attachCanonicalTopBrandIds(config, plan.brandByOffer);
    if (enriched.changed) {
      await port.saveTopBrandConfig(enriched.config, session);
    }
    return enriched.entriesEnriched;
  });
  stats.topBrandEntriesEnriched = topBrandResult;
  return stats;
}
