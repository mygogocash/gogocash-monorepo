"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useDeferredValue, useState, type ReactNode } from "react";
import type {
  AdminV2BrandMatched,
  AdminV2BrandMatchPartner,
  AdminV2FindCampaignFound,
  AdminV2FindCampaignResponse,
} from "@gogocash/contracts";

import { useSystemFeePercent } from "@/hooks/useSystemFeePercent";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import {
  checkBrandShopSlug,
  getCountriesWithRegions,
  joinBrand,
  matchBrands,
  saveBrandCountries,
  undoBrandJoin,
} from "@/lib/api/adminV2BrandsMarketingApi";
import {
  featureReportedOff,
  useFeatureStatus,
} from "@/lib/api/featureStatusApi";
import { fetcher } from "@/lib/axios/client";
import { FEE_STRUCTURE_LOADING } from "@/lib/commissionFee";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { maxCapCurrency } from "@/lib/offerMaxCap";
import { COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY } from "@/lib/query/offersQueries";
import {
  filterCountryOptions,
  LAUNCH_COUNTRY_LABEL,
} from "@/lib/rbac/geoScope";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type { Offer } from "@/types/api";
import type { ResCategoryList } from "@/types/category";

import { ErrorLine } from "../brands/parts";
import { patchOffer } from "../brands/programPage/patchOffer";
import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import PageContainer from "../ui/PageContainer";
import StateBlock from "../ui/StateBlock";
import { findPartnerCampaign } from "../no-offer-brands/noOfferApi";
import {
  attachBodyFromPaste,
  LINK_COUNTRIES,
  LINK_PARTNER_LABELS,
  type LinkCountry,
  type LinkPartner,
} from "../no-offer-brands/noOfferModel";
import BrandGroupStep from "./BrandGroupStep";
import { CampaignBlock, JoinedGroup, NewGroup } from "./CampaignFrames";
import { carryToast } from "./CarriedToast";
import CreateBar from "./CreateBar";
import {
  runCreateChain,
  type ChainLink,
  type ChainPlan,
  type ChainProgress,
} from "./createBrandChain";
import {
  andList,
  brandSlugFrom,
  groupBar,
  joinedName,
  joinRefusal,
  programDraftFrom,
  programDraftProblem,
  programPatchBody,
  programStateWords,
  regionsInMarkets,
  toggleBrandPick,
  toggleCreateNew,
  type BrandPick,
  type CountryChoice,
  type GroupChoice,
  type ProgramDraft,
  WORLDWIDE_NOT_JOINABLE,
} from "./createBrandModel";
import HitBox from "./HitBox";
import LinkFrame, { heldCountries, type HeldLink } from "./LinkFrame";
import NewBrandSections, {
  type CategoryState,
  type SlugState,
} from "./NewBrandSections";
import ProgramSections from "./ProgramSections";
import { useStillMounted } from "./useStillMounted";

export const CREATE_BRAND_SUBTITLE =
  "GoGoCash owns each brand's name, logo and cover. Partners only supply tracking links, rates and terms.";

type Step = "link" | "group" | "joined" | "new";

/** What Get info found, with the brand match when the partner has one. */
type Found = {
  partner: LinkPartner;
  link: string;
  answer: AdminV2FindCampaignResponse;
  match: AdminV2BrandMatched | null;
  held: HeldLink | null;
};

/** The brand already in a country under the typed name (4E, 4F). */
type Existing = {
  country: string;
  brandId: string;
  name: string;
  programs: number;
  /** #5549: false for a worldwide brand when the admin is a country team. */
  joinable: boolean;
};

const GREYED = "pointer-events-none opacity-40 select-none";

function Greyed({ on, children }: { on: boolean; children: ReactNode }) {
  if (!on) return <>{children}</>;
  return (
    <div inert aria-hidden="true" className={`flex flex-col gap-8 ${GREYED}`}>
      {children}
    </div>
  );
}

/**
 * Create brand (#3513, boards 4A to 4F), on `/brands/create-brand` behind
 * the `create-brand` piece. Pick a partner, paste the link, Get info; pick
 * the brand per country or Create new; check the partner's info and fill
 * the program sections; finish with Add to <brand> or Create brand.
 *
 * Founder, 4 Nov 2026 (decision 3 A): a support admin with brands:manage,
 * and anyone while `brand_affiliate_linking` is reported off, gets "Create
 * brand without a link" (the 4E Brand, Logo and cover, and Shop profile
 * sections only): the join, attach and program save are Super Admin only.
 */
export default function CreateBrandPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { apiRole, can, canMutateGlobal, countrySet } = usePermissions();
  const fee = useSystemFeePercent();
  const features = useFeatureStatus();
  const superadmin = isSuperadminApiRole(apiRole);
  const canManage = can("brands:manage") || superadmin;
  const linkingOff = featureReportedOff(
    features.data,
    "brand_affiliate_linking",
  );
  const mode: "viewer" | "noLink" | "link" = !canManage
    ? "viewer"
    : superadmin && !linkingOff
      ? "link"
      : "noLink";

  const [partner, setPartner] = useState<LinkPartner>("involve");
  const [link, setLink] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [findError, setFindError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("link");
  const [choice, setChoice] = useState<GroupChoice>({
    kind: "brands",
    picks: [],
  });
  const [draft, setDraft] = useState<ProgramDraft>(() =>
    programDraftFrom(null),
  );
  const [brandName, setBrandName] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [countries, setCountries] = useState<CountryChoice | null>(null);
  const [linked, setLinked] = useState<string[]>([]);
  const [logo, setLogo] = useState<File | null>(null);
  const [cover, setCover] = useState<File | null>(null);
  const [slugTyped, setSlugTyped] = useState<string | null>(null);
  const [shopVisible, setShopVisible] = useState(true);
  const [progress, setProgress] = useState<ChainProgress>({});
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [impactCountry, setImpactCountry] = useState<LinkCountry | null>(null);
  // Review L12: a write that lands after the admin left never navigates.
  const stillMounted = useStillMounted();

  const regionsQuery = useQuery({
    queryKey: ["admin", "countries-with-regions"],
    queryFn: getCountriesWithRegions,
    staleTime: 10 * 60_000,
    enabled: mode !== "viewer",
  });
  const categoryList = useQuery<ResCategoryList[]>({
    queryKey: ["getCategory", "brand-first-create"],
    queryFn: () => fetcher("/offer/admin/category/list"),
    staleTime: 60_000,
    enabled: mode !== "viewer",
  });

  const allRegions = regionsQuery.data?.regions ?? [];
  const regions = regionsInMarkets(allRegions, countrySet ?? "all");
  const nameOf = (code: string) =>
    allRegions.flatMap((r) => r.countries).find((c) => c.iso2 === code)?.name ??
    LAUNCH_COUNTRY_LABEL[code] ??
    code;

  const answer = found?.answer ?? null;
  const campaign: AdminV2FindCampaignFound | null =
    answer?.status === "found" ? answer : null;
  const impact = answer?.status === "not_supported";
  const linkCountries = found?.match?.from.countries ?? [];
  // Review L8: the link's countries outside the admin's markets.
  const outsideCodes = (found?.match?.countries ?? [])
    .filter((c) => !c.in_your_markets)
    .map((c) => c.country);
  // Review H1, M4: once this page created the brand, the link may only
  // join that brand, and the brand's fields are saved: they are locked.
  const created = Boolean(progress.created);
  const partnerLabel = LINK_PARTNER_LABELS[found?.partner ?? partner];

  /* ---------- Get info ---------- */

  const resetFind = () => {
    setFound(null);
    setFindError(null);
    setStep("link");
    setProgress({});
    setWriteError(null);
  };

  const find = useMutation({
    mutationFn: async (): Promise<Found> => {
      const body = { partner, link: link.trim() };
      const result = await findPartnerCampaign(body);
      if (result.status !== "found") {
        return { ...body, answer: result, match: null, held: null };
      }
      if (result.owner) {
        const owner = result.owner;
        const held: HeldLink = owner.in_your_markets
          ? {
              kind: "named",
              programId: owner.program_id,
              programName: owner.program_name,
              campaignId: result.campaign_id,
              countries: heldCountries(
                owner.countries,
                owner.is_worldwide,
                nameOf,
              ),
            }
          : {
              kind: "unnamed",
              text: "This exact link was added before, in a market outside yours.",
            };
        return { ...body, answer: result, match: null, held };
      }
      const match = await matchBrands({
        partner: partner as AdminV2BrandMatchPartner,
        campaign_id: result.campaign_id,
      });
      if (match.status === "already_added") {
        return {
          ...body,
          answer: result,
          match: null,
          held: { kind: "unnamed", text: match.message },
        };
      }
      if (match.status === "not_found") {
        return {
          ...body,
          answer: { status: "not_found", message: match.message },
          match: null,
          held: null,
        };
      }
      return { ...body, answer: result, match, held: null };
    },
    onSuccess: (next) => {
      setFound(next);
      setFindError(null);
      setProgress({});
      if (next.held || next.answer.status === "not_found") {
        setStep("link");
        return;
      }
      // Recommended rows come ticked (board 4B).
      const picks: BrandPick[] = [];
      for (const country of next.match?.countries ?? []) {
        if (!country.in_your_markets) continue;
        const best = country.candidates.find(
          (c) => c.recommended && !c.switched_off && c.joinable,
        );
        if (best) {
          picks.push({
            country: country.country,
            brandId: best.brand_id,
            name: best.name,
            logo: best.logo,
          });
        }
      }
      setChoice({ kind: "brands", picks });
      setStep("group");
    },
    onError: (error) => {
      setFound(null);
      setFindError(getApiErrorMessage(error, "Get info did not finish."));
    },
  });

  /* ---------- 4E: the brand already in a country under the typed name ---------- */

  const typedName = useDeferredValue(brandName.trim());
  const nameCheck = useQuery({
    queryKey: [
      "create-brand",
      "name-check",
      found?.partner,
      campaign?.campaign_id,
      typedName,
    ],
    queryFn: () =>
      matchBrands({
        partner: found!.partner as AdminV2BrandMatchPartner,
        campaign_id: campaign!.campaign_id,
        name: typedName,
      }),
    enabled: step === "new" && Boolean(campaign && found?.match && typedName),
  });
  const existing: Existing[] = [];
  if (step === "new" && nameCheck.data?.status === "matched") {
    for (const country of nameCheck.data.countries) {
      if (!country.in_your_markets) continue;
      const same = country.candidates.find(
        (c) => c.reason === "same_name_and_website" && !c.switched_off,
      );
      if (same) {
        existing.push({
          country: country.country,
          brandId: same.brand_id,
          name: same.name,
          programs: same.programs_in_country,
          joinable: same.joinable,
        });
      }
    }
  }
  const existingCodes = existing.map((e) => e.country);
  const marketCodes = new Set(
    regions.flatMap((r) => r.countries.map((c) => c.iso2)),
  );
  // Until the admin changes it: the link's countries, less the ones the
  // brand is already in ("countries the brand is already in start unticked").
  const countryChoice: CountryChoice = countries ?? {
    worldwide: false,
    codes: linkCountries.filter(
      (code) => marketCodes.has(code) && !existingCodes.includes(code),
    ),
  };
  const nothingNew =
    step === "new" &&
    linkCountries.length > 0 &&
    linkCountries.every((code) => existingCodes.includes(code));
  const linkedExisting = created
    ? []
    : existing.filter((e) => linked.includes(e.country));

  /* ---------- Impact: the country the pasted link opens in (review M5) ---------- */

  const impactOptions = filterCountryOptions(
    LINK_COUNTRIES.map((value) => ({ value, label: value })),
    countrySet ?? "all",
  ).map((o) => o.value as LinkCountry);
  const impactPreferred = (() => {
    // The picked brand's country (4C), or the new brand's first (4E), when
    // it is one the admin may write; else the admin's first market.
    const raw =
      step === "new"
        ? countryChoice.codes[0] && nameOf(countryChoice.codes[0])
        : choice.kind === "brands"
          ? choice.picks[0]?.defaultCountry
          : undefined;
    const named = raw
      ? LINK_COUNTRIES.find((c) => c.toLowerCase() === raw.trim().toLowerCase())
      : undefined;
    return named && impactOptions.includes(named)
      ? named
      : (impactOptions[0] ?? null);
  })();
  const attachCountry =
    impactCountry && impactOptions.includes(impactCountry)
      ? impactCountry
      : impactPreferred;

  /* ---------- category, slug ---------- */

  const listedNames = [
    ...new Set(
      (Array.isArray(categoryList.data) ? categoryList.data : [])
        .map((row) => (typeof row?.name === "string" ? row.name.trim() : ""))
        .filter(Boolean),
    ),
  ];
  const defaultCategory =
    listedNames.find(
      (n) =>
        campaign?.category &&
        n.toLowerCase() === campaign.category.toLowerCase(),
    ) ??
    listedNames.find((n) => n.toLowerCase() === "shopping") ??
    "";
  const pickedCategory = category ?? defaultCategory;
  const categoryState: CategoryState = categoryList.isPending
    ? { kind: "loading" }
    : categoryList.isError
      ? {
          kind: "error",
          retrying: categoryList.isFetching,
          onRetry: () => void categoryList.refetch(),
        }
      : { kind: "ready", names: listedNames };

  const autoSlug = brandSlugFrom(
    brandName,
    countryChoice.worldwide ? [] : countryChoice.codes,
  );
  const slug = slugTyped ?? autoSlug;
  const slugQuery = useDeferredValue(slug.trim());
  const slugCheck = useQuery({
    queryKey: ["create-brand", "slug", slugQuery],
    queryFn: () => checkBrandShopSlug({ slug: slugQuery }),
    enabled:
      mode !== "viewer" &&
      (step === "new" || mode === "noLink") &&
      Boolean(slugQuery),
  });
  const slugState: SlugState = !slug.trim()
    ? { kind: "none" }
    : slugCheck.isError
      ? { kind: "error", message: getApiErrorMessage(slugCheck.error) }
      : slugCheck.data && slugCheck.data.slug === slug.trim().toLowerCase()
        ? { kind: "answer", check: slugCheck.data }
        : { kind: "checking" };
  const slugRefused = slugState.kind === "answer" && !slugState.check.available;

  /* ---------- the writes ---------- */

  const refetchAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["brand-pages"] });
    void queryClient.invalidateQueries({ queryKey: ["offers", "list"] });
    void queryClient.invalidateQueries({
      queryKey: COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY,
    });
    void queryClient.invalidateQueries({ queryKey: ["brands", "no-offer"] });
    void queryClient.invalidateQueries({ queryKey: ["getOffersDetailData"] });
  };

  const deps = {
    createBrand: (form: FormData) => apiClient.createCanonicalBrand(form),
    saveCountries: (id: string, codes: string[]) =>
      saveBrandCountries(id, { countries: codes }),
    join: joinBrand,
    attach: (
      id: string,
      body: Parameters<typeof apiClient.attachAffiliateIntegration>[1],
    ) => apiClient.attachAffiliateIntegration(id, body),
    readProgram: (id: string) =>
      fetcher(`/offer/admin/${encodeURIComponent(id)}`) as Promise<Offer>,
    patchProgram: patchOffer,
  };

  const programFor = (stored: Offer) =>
    programPatchBody(draft, fee.feePercent, stored);

  const brandForm = (): FormData => {
    const form = new FormData();
    const firstCode = countryChoice.codes[0] ?? regions[0]?.countries[0]?.iso2;
    form.append("brand_name", brandName.trim());
    // As today's form: the country's name ("Thailand").
    form.append("default_country", firstCode ? nameOf(firstCode) : "");
    form.append(
      "is_global",
      String(Boolean(canMutateGlobal ?? true) && countryChoice.worldwide),
    );
    form.append(
      "categories",
      JSON.stringify(pickedCategory ? [pickedCategory] : []),
    );
    if (slug.trim()) form.append("shop_slug", slug.trim());
    form.append("shop_visible", String(shopVisible));
    if (logo) form.append("logo", logo);
    if (cover) form.append("banner", cover);
    return form;
  };

  const linkFor = (): ChainLink | undefined => {
    if (!found) return undefined;
    if (campaign && found.match) {
      return {
        kind: "join",
        partner: found.partner as AdminV2BrandMatchPartner,
        campaignId: campaign.campaign_id,
        countries: linkCountries,
      };
    }
    if (impact) {
      return {
        kind: "attach",
        body: attachBodyFromPaste({
          partner: "impact",
          trackingLink: found.link,
          country: attachCountry ?? impactOptions[0],
        }),
      };
    }
    return undefined;
  };

  const run = async (
    plan: ChainPlan,
    done: (kept: ChainProgress, go: (path: string) => void) => void,
  ) => {
    setBusy(true);
    setWriteError(null);
    let kept = progress;
    const result = await runCreateChain(plan, progress, deps, (next) => {
      kept = next;
      setProgress(next);
    });
    setBusy(false);
    if (!result.ok) {
      // A join that went through earlier, its result withheld (#4336):
      // pressing again gets the same answer, so it is never offered.
      setWriteError(
        kept.brandId && plan.create && !result.joinedEarlier
          ? `${result.message} The brand is created: press the button again to finish. It is not created twice.`
          : result.message,
      );
      if (kept.brandId) refetchAll();
      return;
    }
    refetchAll();
    // Review L12 and round 2 L-c: a page the admin left never navigates,
    // but the lists still refetch and the toast is still carried (the
    // layout shows it on whatever page the admin is on).
    done(result.progress, (path) => {
      if (stillMounted()) router.push(path);
    });
  };

  const countriesWords = countryChoice.worldwide
    ? "every country"
    : andList(countryChoice.codes.map(nameOf));

  const undoFor = (undoId: string | undefined, brand: string) =>
    undoId
      ? {
          run: async () => {
            await undoBrandJoin(undoId);
            refetchAll();
            return {
              title: "Undone",
              text: `The link is out of ${brand} again.`,
            };
          },
        }
      : undefined;

  const addToBrand = (picks: readonly BrandPick[]) => {
    const target = picks[0];
    if (!target || !campaign) return;
    const brand = target.name;
    void run(
      { brandId: target.brandId, link: linkFor(), program: programFor },
      (kept, go) => {
        carryToast({
          title: `Added to ${brand}`,
          text: `${campaign.name || "The link"} is in ${brand} in ${andList(linkCountries.map(nameOf))}. ${kept.program ? programStateWords(kept.program) : ""}`.trim(),
          undo: undoFor(kept.undoId, brand),
        });
        go(
          `/brands/brand/${encodeURIComponent(target.brandId)}/${encodeURIComponent(linkCountries[0] ?? target.country)}`,
        );
      },
    );
  };

  const createBrand = (withLink: boolean) => {
    const name = brandName.trim();
    // Review round 2 L-e: a later name check cannot change what a retry saves.
    setCountries(countryChoice);
    void run(
      {
        create: {
          form: brandForm(),
          countries: countryChoice.worldwide ? [] : countryChoice.codes,
        },
        ...(withLink ? { link: linkFor(), program: programFor } : {}),
      },
      (kept, go) => {
        carryToast({
          title: `${name} created in ${countriesWords}`,
          text: withLink
            ? `The link is in ${name}. ${kept.program ? programStateWords(kept.program) : ""}`.trim()
            : "It shows on No-offer brands for a Super Admin to link.",
        });
        go("/brands");
      },
    );
  };

  /* ---------- the bar ---------- */

  const programProblem = programDraftProblem(draft);
  // Review M6, L8: what the join would refuse for this link, before
  // anything is written (a link with no countries, or one reaching outside
  // the admin's markets).
  const linkProblem =
    campaign && found?.match
      ? joinRefusal(
          linkCountries
            .filter((code) => !outsideCodes.includes(code))
            .map((country) => ({ country, brandId: "", name: "", logo: "" })),
          linkCountries,
          nameOf,
          outsideCodes,
        )
      : impact && !attachCountry
        ? "None of your markets can take a pasted Impact link."
        : null;
  const feeProblem = fee.isPending ? FEE_STRUCTURE_LOADING : null;
  const brandProblem = (): string | null => {
    if (!brandName.trim()) return "Type the brand name to create";
    if (categoryList.isPending) {
      return "Wait for the category list to load, then create the brand.";
    }
    if (categoryList.isError) {
      return "The category list cannot be read, so the brand would have no category. Press Retry, then create the brand.";
    }
    if (!countryChoice.worldwide && countryChoice.codes.length === 0) {
      return "Pick a country to create";
    }
    if (!logo) return "Add the square logo to create";
    if (slugRefused) return "Change the shop slug to create";
    return null;
  };

  let bar: {
    title: string;
    line: string;
    action: string;
    disabled: boolean;
    onAction: () => void;
  } | null = null;

  const countriesProblem =
    !progress.countriesSaved &&
    !countryChoice.worldwide &&
    countryChoice.codes.length === 0
      ? "Pick a country to create"
      : null;
  if (mode === "noLink") {
    // Once created, only the countries can still be missing (round 2 L-a);
    // the slug check would call the brand's own slug taken.
    const problem = created ? countriesProblem : brandProblem();
    bar = {
      title: problem ?? "Ready to create",
      line: `Creates ${brandName.trim() || "the brand"}${countriesWords ? ` in ${countriesWords}` : ""}. A Super Admin adds its link later.`,
      action: "Create brand",
      disabled: Boolean(problem),
      onAction: () => createBrand(false),
    };
  } else if (mode === "link" && step === "group") {
    const words =
      impact && choice.kind === "brands" && choice.picks.length
        ? {
            title: `Add the link to ${choice.picks[0].name}`,
            line: "Next, check the partner's info.",
          }
        : groupBar(choice, nameOf);
    const picked = choice.kind === "new" || choice.picks.length > 0;
    bar = {
      ...words,
      action: "Confirm",
      disabled: !picked,
      onAction: () => {
        if (choice.kind === "new" && created) {
          // Review M4: the brand this page made is kept, so a retry never
          // makes a second one.
          setStep("new");
          return;
        }
        setDraft(programDraftFrom(campaign));
        setProgress({});
        setWriteError(null);
        if (choice.kind === "new") {
          setBrandName(found?.match?.from.name ?? campaign?.name ?? "");
          setCountries(null);
          setLinked([]);
          setStep("new");
        } else {
          setStep("joined");
        }
      },
    };
  } else if (mode === "link" && step === "joined" && choice.kind === "brands") {
    const refusal = impact
      ? null
      : joinRefusal(choice.picks, linkCountries, nameOf, outsideCodes);
    const problem = refusal ?? programProblem ?? feeProblem;
    const brand = joinedName(choice.picks);
    bar = {
      title: problem ? "Not ready to add" : "Ready to add",
      line:
        problem ??
        `The link joins ${brand}${linkCountries.length ? ` in ${andList(linkCountries.map(nameOf))}` : ""}.`,
      action: `Add to ${brand}`,
      disabled: Boolean(problem) || impact,
      onAction: () => addToBrand(choice.picks),
    };
    if (impact) {
      // Impact attaches to an existing brand with the pasted link.
      const target = choice.picks[0];
      bar = {
        title: linkProblem ?? programProblem ?? feeProblem ?? "Ready to add",
        line: `The link is added to ${target?.name ?? "the brand"} in ${attachCountry ?? "no country"}, as pasted.`,
        action: `Add to ${target?.name ?? "the brand"}`,
        disabled:
          Boolean(linkProblem ?? programProblem ?? feeProblem) || !target,
        onAction: () => {
          if (!target || !found || !attachCountry) return;
          void run(
            {
              brandId: target.brandId,
              link: {
                kind: "attach",
                body: attachBodyFromPaste({
                  partner: "impact",
                  trackingLink: found.link,
                  country: attachCountry,
                }),
              },
              program: programFor,
            },
            (kept, go) => {
              carryToast({
                title: `Added to ${target.name}`,
                text: kept.program
                  ? programStateWords(kept.program)
                  : undefined,
              });
              go("/brands");
            },
          );
        },
      };
    }
  } else if (mode === "link" && step === "new") {
    const existingBrand = existing[0];
    if (linkedExisting.length > 0) {
      const brands = new Set(linkedExisting.map((e) => e.brandId));
      const target = linkedExisting[0];
      const problem =
        brands.size > 1
          ? joinRefusal(
              linkedExisting.map((e) => ({
                country: e.country,
                brandId: e.brandId,
                name: e.name,
                logo: "",
              })),
              linkCountries,
              nameOf,
              outsideCodes,
            )
          : !nothingNew &&
              (countryChoice.worldwide || countryChoice.codes.length > 0)
            ? `A link is in one brand. Undo the links to create a new brand, or untick the new countries to add the link to ${target.name}.`
            : nothingNew && linkedExisting.length < existing.length
              ? "Nothing new to create. Link each country above."
              : (linkProblem ?? programProblem ?? feeProblem);
      bar = {
        title: nothingNew
          ? `${target.name} is already in every country`
          : problem
            ? "Not ready to add"
            : "Ready to add",
        line:
          problem ??
          `The link joins ${target.name} in ${andList(linkCountries.map(nameOf))}.`,
        action: `Add to ${target.name}`,
        disabled: Boolean(problem),
        onAction: () =>
          addToBrand([
            {
              country: target.country,
              brandId: target.brandId,
              name: target.name,
              logo: "",
            },
          ]),
      };
    } else if (created) {
      const problem =
        countriesProblem ?? linkProblem ?? programProblem ?? feeProblem;
      bar = {
        title: problem ?? "Ready to finish",
        line: `${brandName.trim()} is created. The link joins it${linkCountries.length ? ` in ${andList(linkCountries.map(nameOf))}` : ""}.`,
        action: "Create brand",
        disabled: Boolean(problem),
        onAction: () => createBrand(true),
      };
    } else if (nothingNew && existingBrand) {
      bar = {
        title: `${existingBrand.name} is already in every country`,
        line: existing.some((e) => !e.joinable)
          ? `Nothing new to create. ${WORLDWIDE_NOT_JOINABLE}`
          : "Nothing new to create. Link each country above.",
        action: `Add to ${existingBrand.name}`,
        disabled: true,
        onAction: () => {},
      };
    } else {
      const problem =
        brandProblem() ?? linkProblem ?? programProblem ?? feeProblem;
      bar = {
        title: problem ?? "Ready to create",
        line: `Creates ${brandName.trim() || "the brand"}${countriesWords ? ` in ${countriesWords}` : ""}.${linkCountries.length ? ` The link joins it in ${andList(linkCountries.map(nameOf))}.` : ""}`,
        action: "Create brand",
        disabled: Boolean(problem),
        onAction: () => createBrand(true),
      };
    }
  }

  /* ---------- render ---------- */

  const header = (
    <PageHeader
      title="Create brand"
      icon="plus"
      tile="accent"
      subtitle={CREATE_BRAND_SUBTITLE}
    />
  );

  if (mode === "viewer") {
    return (
      <div className="flex flex-col gap-8">
        {header}
        <Notice tone="rule">
          You do not have permission to manage Brands.
        </Notice>
        <LinkFrame
          partner={partner}
          link={link}
          onPartner={setPartner}
          onLink={setLink}
          onGetInfo={() => {}}
          finding={false}
          answer={null}
          held={null}
          error={null}
          disabled
        />
      </div>
    );
  }

  const regionsState = regionsQuery.isPending ? (
    <StateBlock variant="loading" shape="lines" label="Loading countries" />
  ) : regionsQuery.isError ? (
    <StateBlock
      variant="error"
      what="countries"
      reason={getApiErrorMessage(regionsQuery.error)}
      onRetry={() => void regionsQuery.refetch()}
    />
  ) : null;

  const countriesHelp = (() => {
    const left = existingCodes.length
      ? `${andList(existingCodes.map(nameOf))} ${existingCodes.length === 1 ? "is" : "are"} left out: ${existing[0].name} is already there. `
      : "";
    const pick = countryChoice.worldwide
      ? "Members in every country see this brand."
      : countryChoice.codes.length === 0
        ? "Pick Worldwide or at least one country."
        : "Only members in these countries see this brand.";
    return `${linkCountries.length ? "From the partner's countries. " : ""}${left}${nothingNew ? "" : pick}`;
  })();

  const brandSections = (first: number, hits: ReactNode, grey: boolean) => (
    <NewBrandSections
      first={first}
      locked={created}
      countriesLocked={Boolean(progress.countriesSaved)}
      name={brandName}
      onName={setBrandName}
      categories={categoryState}
      category={pickedCategory}
      onCategory={setCategory}
      regions={regions}
      regionsState={regionsState}
      countries={countryChoice}
      onCountries={setCountries}
      allowWorldwide={Boolean(canMutateGlobal ?? true)}
      countriesHelp={countriesHelp}
      nameOf={nameOf}
      hits={hits}
      media={(children) => <Greyed on={grey || created}>{children}</Greyed>}
      logo={logo}
      onLogo={setLogo}
      cover={cover}
      onCover={setCover}
      slug={slug}
      onSlug={setSlugTyped}
      slugAuto={slugTyped === null}
      slugState={slugState}
      shopVisible={shopVisible}
      onShopVisible={setShopVisible}
    />
  );

  const program = (first: number) => (
    <ProgramSections
      draft={draft}
      onChange={setDraft}
      number={first}
      feePercent={fee.feePercent}
      feeIsFallback={fee.isFallback}
      feePending={fee.isPending}
      capCurrency={maxCapCurrency(campaign?.currency)}
      partnerRate={campaign?.rate ?? ""}
      partnerDays={{
        tracking: campaign?.tracking_days ?? null,
        confirm: campaign?.confirm_days ?? null,
      }}
    />
  );

  const campaignBlock = (number: number) =>
    campaign ? (
      <CampaignBlock
        number={number}
        partnerLabel={partnerLabel}
        found={campaign}
        countries={andList(linkCountries.map(nameOf))}
      />
    ) : null;

  // Reviews M4 and round 2 L-a: what POST /brand saved is locked once it lands.
  const createdNotice = created ? (
    <Notice tone="rule">
      {brandName.trim()} is created. Its name, category, logo and shop profile
      are saved: change them on the brand page.{" "}
      {progress.countriesSaved ? "" : "Its countries are not saved yet. "}
      Press Create brand to finish
      {mode === "link" ? " adding the link." : "."}
    </Notice>
  ) : null;

  let body: ReactNode = null;
  if (mode === "noLink") {
    body = (
      <>
        <Notice tone="rule">
          {linkingOff
            ? `Linking a brand is not available yet. ${linkingOff.whenOff}`
            : "A Super Admin adds tracking links. Create the brand now: it shows on No-offer brands for a Super Admin to link."}
        </Notice>
        {createdNotice}
        {brandSections(1, null, false)}
      </>
    );
  } else {
    const linkFrame = (
      <LinkFrame
        partner={partner}
        link={link}
        onPartner={(next) => {
          setPartner(next);
          resetFind();
        }}
        onLink={(next) => {
          setLink(next);
          if (found) resetFind();
        }}
        onGetInfo={() => find.mutate()}
        finding={find.isPending}
        answer={answer}
        held={found?.held ?? null}
        error={findError}
        disabled={busy || created}
      />
    );
    const impactCountryField = impact ? (
      <FormField
        label="Country"
        as="select"
        value={attachCountry ?? ""}
        disabled={busy || created}
        options={
          impactOptions.length
            ? impactOptions.map((value) => ({ value, label: value }))
            : [{ value: "", label: "None of your markets" }]
        }
        onChange={(event) =>
          setImpactCountry(event.target.value as LinkCountry)
        }
        help="The country the pasted link opens in, as today's form asks."
      />
    ) : null;
    const hits = (created ? [] : existing).map((e) =>
      linked.includes(e.country) ? (
        <HitBox
          key={e.country}
          done
          title={`Linked to ${e.name} in ${nameOf(e.country)}`}
          action={
            <Button
              variant="secondary"
              aria-label={`Undo the link to ${e.name} in ${nameOf(e.country)}`}
              onClick={() => setLinked(linked.filter((c) => c !== e.country))}
            >
              Undo
            </Button>
          }
        >
          This link joins {e.name} when you finish.
        </HitBox>
      ) : !e.joinable ? (
        <HitBox key={e.country} title="We have already promoted this brand">
          {e.name} is already in {nameOf(e.country)} · {e.programs}{" "}
          {e.programs === 1 ? "program" : "programs"}. {WORLDWIDE_NOT_JOINABLE}
        </HitBox>
      ) : (
        <HitBox
          key={e.country}
          title="We have already promoted this brand"
          action={
            <Button
              variant="secondary"
              aria-label={`Link to ${e.name} in ${nameOf(e.country)}`}
              onClick={() => setLinked([...linked, e.country])}
            >
              Link
            </Button>
          }
        >
          {e.name} is already in {nameOf(e.country)} · {e.programs}{" "}
          {e.programs === 1 ? "program" : "programs"}. Link adds this link to
          it.
        </HitBox>
      ),
    );
    body = (
      <>
        {linkFrame}
        {step === "group" ? (
          <BrandGroupStep
            from={found?.match ? { name: found.match.from.name } : null}
            category={campaign?.category ?? ""}
            countries={found?.match?.countries ?? []}
            linkCountries={linkCountries}
            choice={choice}
            onToggle={(next) => setChoice(toggleBrandPick(choice, next))}
            onReplace={(picks) => setChoice({ kind: "brands", picks })}
            onCreateNew={() => setChoice(toggleCreateNew(choice))}
            nameOf={nameOf}
          />
        ) : null}
        {step === "joined" && choice.kind === "brands" ? (
          <>
            <JoinedGroup
              picks={choice.picks}
              nameOf={nameOf}
              onChange={created ? undefined : () => setStep("group")}
            />
            {impactCountryField}
            {campaignBlock(3)}
            {program(campaign ? 4 : 3)}
          </>
        ) : null}
        {step === "new" ? (
          <>
            <NewGroup
              linkCountries={linkCountries}
              nameOf={nameOf}
              onChange={created ? undefined : () => setStep("group")}
            />
            {impactCountryField}
            {createdNotice}
            {brandSections(
              3,
              !created && hits.length ? hits : null,
              nothingNew,
            )}
            <Greyed on={nothingNew}>
              {campaignBlock(6)}
              {program(campaign ? 7 : 6)}
            </Greyed>
          </>
        ) : null}
      </>
    );
  }

  return (
    <PageContainer width="reading" gap="loose">
      {header}
      {body}
      {writeError ? <ErrorLine>{writeError}</ErrorLine> : null}
      {bar ? (
        <CreateBar
          title={bar.title}
          line={bar.line}
          action={bar.action}
          disabled={bar.disabled}
          busy={busy}
          onAction={bar.onAction}
          onCancel={() => router.push("/brands")}
        />
      ) : null}
    </PageContainer>
  );
}
