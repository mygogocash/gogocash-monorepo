/**
 * Create brand's writes (#3513, 4C, 4E, 4F), in the order the card sets:
 * (1) `POST /brand`, (2) `PUT /brand/:id/countries`, (3) the join or the
 * attach, (4) `PATCH /admin/update-offer/:id`.
 *
 * What is done is kept in `ChainProgress` and skipped on a retry, so a retry
 * never creates the brand twice (classic parity, `createdBrandId`) and sends
 * the join's request id again, which the API answers without joining twice
 * (#5550). A failed step names itself and shows the server's words.
 */
import type {
  AdminV2BrandJoinErrorCode,
  AdminV2BrandJoinRequest,
  AdminV2BrandJoinResponse,
  AdminV2BrandMatchPartner,
} from "@gogocash/contracts";

import type {
  AttachAffiliateIntegrationInput,
  CanonicalBrand,
} from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { Offer } from "@/types/api";

import { isRefusal } from "../ui/refusal";

import { newRequestId } from "./createBrandModel";

export type ChainStep = "brand" | "countries" | "link" | "program";

export type ChainLink =
  | {
      kind: "join";
      partner: AdminV2BrandMatchPartner;
      campaignId: string;
      /** Every country of the link, ISO-2: the join names the brand in each. */
      countries: string[];
    }
  | { kind: "attach"; body: AttachAffiliateIntegrationInput };

export type ChainPlan = {
  /** Create new: the brand form and its countries (ISO-2; [] = worldwide). */
  create?: { form: FormData; countries: string[] };
  /** The brand the link joins when nothing is created. */
  brandId?: string;
  link?: ChainLink;
  /** The sections' PATCH body, built on the program as stored. */
  program?: (stored: Offer) => FormData;
};

export type ChainProgress = {
  brandId?: string;
  /** `brandId` is the brand this page created (POST /brand). */
  created?: boolean;
  countriesSaved?: boolean;
  requestId?: string;
  programId?: string;
  undoId?: string;
  program?: Offer;
  programSaved?: boolean;
};

export type ChainDeps = {
  createBrand: (form: FormData) => Promise<CanonicalBrand>;
  saveCountries: (brandId: string, countries: string[]) => Promise<unknown>;
  join: (body: AdminV2BrandJoinRequest) => Promise<AdminV2BrandJoinResponse>;
  attach: (
    brandId: string,
    body: AttachAffiliateIntegrationInput,
  ) => Promise<Offer>;
  readProgram: (programId: string) => Promise<Offer>;
  patchProgram: (programId: string, body: FormData) => Promise<void>;
};

export type ChainResult =
  | { ok: true; progress: ChainProgress }
  | {
      ok: false;
      step: ChainStep;
      message: string;
      progress: ChainProgress;
      /**
       * The join under this request id went through earlier; only its result
       * is withheld, because the join covers a country now outside the
       * admin's markets (403 `BRAND_JOIN_REPLAY_OUT_OF_SCOPE`, #4336). The
       * join ran (it may have been undone since), so nothing "did not
       * finish", and pressing again gets the same answer. The program
       * settings were not saved, and `message` says so.
       */
      joinedEarlier?: true;
    };

/** Review H1: the refusal when the plan names another brand. */
const BRAND_ALREADY_MADE =
  "This page already created a brand for this link, so the link can only join that brand. Press Create brand to finish it.";

const STEP_WORDS: Record<ChainStep, string> = {
  brand: "Creating the brand",
  countries: "Saving the brand's countries",
  link: "Adding the link",
  program: "Saving the program",
};

const REPLAY_OUT_OF_SCOPE: AdminV2BrandJoinErrorCode =
  "BRAND_JOIN_REPLAY_OUT_OF_SCOPE";

/**
 * After the join's coded 403 the chain stops at the link, so the program
 * settings (4C, 4E) are never sent; an admin reading only the server's words
 * could take the brand as done (review round 1 auth L2 on #5717).
 */
const PROGRAM_NOT_SAVED =
  "The program settings on this page were not saved: an admin whose markets hold every country of the link must set them.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The join's coded replay 403: an earlier send of this request id joined the
 * link. The 403 is the kit's `isRefusal`; the code is on the body the
 * admin client rejects as `data` (a raw axios error carries it on
 * `response.data`).
 */
function joinWithheld(error: unknown): boolean {
  if (!isRefusal(error) || !isRecord(error)) return false;
  const response = isRecord(error.response) ? error.response : error;
  const data = isRecord(response.data) ? response.data : {};
  return data.code === REPLAY_OUT_OF_SCOPE;
}

/** "Saving the brand's countries did not finish: <the server's words>" */
function chainFailure(step: ChainStep, error: unknown): string {
  return `${STEP_WORDS[step]} did not finish: ${getApiErrorMessage(
    error,
    "no answer from the server.",
  )}`;
}

/**
 * Runs what is left of the plan. `progress` is what earlier tries finished;
 * `onProgress` hears each step as it lands, so the page keeps it for a retry.
 */
export async function runCreateChain(
  plan: ChainPlan,
  progress: ChainProgress,
  deps: ChainDeps,
  onProgress: (next: ChainProgress) => void,
): Promise<ChainResult> {
  let state: ChainProgress = { ...progress };
  const land = (next: ChainProgress) => {
    state = next;
    onProgress(state);
  };
  let step: ChainStep = "brand";
  try {
    if (plan.create) {
      step = "brand";
      if (!state.brandId) {
        const brand = await deps.createBrand(plan.create.form);
        land({ ...state, brandId: brand._id, created: true });
      }
      step = "countries";
      if (!state.countriesSaved) {
        await deps.saveCountries(state.brandId!, plan.create.countries);
        land({ ...state, countriesSaved: true });
      }
    } else if (plan.brandId) {
      // Review H1: a brand this page already made (or joined) is the only
      // one the link may join now; the toast and Undo would name another.
      if (state.brandId && state.brandId !== plan.brandId) {
        return {
          ok: false,
          step: "link",
          message: BRAND_ALREADY_MADE,
          progress: state,
        };
      }
      if (!state.brandId) land({ ...state, brandId: plan.brandId });
    }

    if (plan.link && !state.programId) {
      step = "link";
      const brandId = state.brandId!;
      if (plan.link.kind === "join") {
        const requestId = state.requestId ?? newRequestId();
        if (!state.requestId) land({ ...state, requestId });
        const answer = await deps.join({
          partner: plan.link.partner,
          campaign_id: plan.link.campaignId,
          picks: plan.link.countries.map((country) => ({
            country,
            brand_id: brandId,
          })),
          request_id: requestId,
        });
        land({
          ...state,
          programId: answer.join.program_id,
          undoId: answer.join.undo_id,
        });
      } else {
        const offer = await deps.attach(brandId, plan.link.body);
        land({ ...state, programId: offer._id });
      }
    }

    if (plan.program && state.programId && !state.programSaved) {
      step = "program";
      const stored = state.program ?? (await deps.readProgram(state.programId));
      if (!state.program) land({ ...state, program: stored });
      await deps.patchProgram(state.programId, plan.program(stored));
      land({ ...state, programSaved: true });
    }
    return { ok: true, progress: state };
  } catch (error) {
    if (step === "link" && joinWithheld(error)) {
      // The server's words say the join under this request id went through
      // earlier and why nothing more of it can be shown; no step name in
      // front of them. The program step after the link never ran.
      const words = getApiErrorMessage(error);
      return {
        ok: false,
        step,
        message: plan.program ? `${words} ${PROGRAM_NOT_SAVED}` : words,
        progress: state,
        joinedEarlier: true,
      };
    }
    return {
      ok: false,
      step,
      message: chainFailure(step, error),
      progress: state,
    };
  }
}
