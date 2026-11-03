"use client";

import { COUNTRY_FEE_LANES, type CountryFeeLane } from "@gogocash/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ChangeEvent } from "react";

import type { MarketAvailabilityView } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import Button from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import type { ToastMessage } from "../ui/Toast";
import {
  MARKETS_OVERVIEW_KEY,
  addCountry,
  setMarketSwitch,
} from "./marketsApi";

/**
 * 1C, Add a country: the live Create country fields (code, name, time zone,
 * fee rule, open now) in the 440px side panel. Super Admin only, as the
 * server's `POST /admin/countries`. "Open now" is a second write after the
 * country exists; if only that one fails, the country stays added and closed.
 *
 * A new country's withdrawals read Running, so opening it starts payouts too.
 * On the US dollar lane that uses the US dollar rule. A Thai baht lane country
 * has no fee rule until one is added in Fee structure, so it cannot open here.
 */

/** Board 1C's fee rule words: the rule the lane gives the new country. */
const FEE_LANE_WORDS: Record<CountryFeeLane, string> = {
  USD: "Uses the US dollar rule",
  THB: "Needs its own rule (Thai baht lane)",
};

const FEE_LANE_HELP: Record<CountryFeeLane, string> = {
  USD: "You can give it its own rule later on Fee structure.",
  THB: "It needs its own rule on Fee structure before it can open.",
};

/**
 * Board 1C's line under Open now. On the US dollar lane it also says that
 * opening starts payouts; a Thai baht lane country cannot open here.
 */
const OPEN_NOW_HELP: Record<CountryFeeLane, string> = {
  USD: "Leave off until the app menu and legal documents are ready. Withdrawals run there too once it opens, unless you pause them.",
  THB: "A Thai baht lane country has no fee rule until you add one in Fee structure. Open it from the list after that.",
};

/** What opening left running, in the words of the view the server answered. */
function openedWords(view: MarketAvailabilityView, code: string): string {
  const state = view.availability[code];
  if (!state) return "New sign-ups are open there.";
  return state.withdrawalsEnabled
    ? "New sign-ups are open there, and withdrawals are running."
    : "New sign-ups are open there. Withdrawals are paused.";
}

const CHECKBOX =
  "accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed";

const CODE = /^[A-Z]{2}$/;

type Props = {
  /** Codes already in the list, so a repeat is caught before the server. */
  existing: readonly string[];
  onClose: () => void;
  onAdded: (message: ToastMessage) => void;
};

export default function AddCountryPanel({ existing, onClose, onAdded }: Props) {
  const queryClient = useQueryClient();
  const openHelpId = useId();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [timezone, setTimezone] = useState("Asia/Bangkok");
  const [feeLane, setFeeLane] = useState<CountryFeeLane>("USD");
  const [openNow, setOpenNow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canOpenNow = feeLane === "USD";
  // The lane decides, so a tick left over from the other lane never opens it.
  const opening = openNow && canOpenNow;

  const repeated = CODE.test(code) && existing.includes(code);
  const ready =
    CODE.test(code) &&
    !repeated &&
    name.trim() !== "" &&
    timezone.trim() !== "";

  const add = useMutation({
    mutationFn: async () => {
      await addCountry({
        iso2: code,
        name: name.trim(),
        timezone: timezone.trim(),
        feeLane,
      });
      if (!opening)
        return { text: "New sign-ups stay closed until you open them." };
      try {
        const view = await setMarketSwitch({ market: code, launched: true });
        return { text: openedWords(view, code) };
      } catch (failure) {
        return {
          text: `It was not opened: ${getApiErrorMessage(failure, "the server did not answer.")}`,
        };
      }
    },
    onSuccess: ({ text }) => {
      void queryClient.invalidateQueries({ queryKey: MARKETS_OVERVIEW_KEY });
      onAdded({ title: `Added ${name.trim()}`, text });
    },
    onError: (failure) => {
      setError(getApiErrorMessage(failure, "The country was not added."));
    },
  });

  const busy = add.isPending;

  return (
    <DetailPanel
      open
      title="Add a country"
      density="roomy"
      closeLabel="Close Add a country"
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!ready || busy}
            onClick={() => {
              setError(null);
              add.mutate();
            }}
          >
            {busy ? "Adding…" : "Add country"}
          </Button>
        </div>
      }
    >
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        It starts closed to new sign-ups unless you tick the box.
      </p>
      <FormField
        label="Country code"
        mono
        maxLength={2}
        autoComplete="off"
        value={code}
        disabled={busy}
        state={repeated ? "invalid" : "default"}
        help={
          repeated
            ? "This country is already in the list."
            : "2 letters, like TH or PH."
        }
        onChange={(event: ChangeEvent<HTMLInputElement>) =>
          setCode(event.target.value.toUpperCase().replace(/[^A-Z]/g, ""))
        }
      />
      <FormField
        label="Name"
        value={name}
        disabled={busy}
        onChange={(event: ChangeEvent<HTMLInputElement>) =>
          setName(event.target.value)
        }
      />
      <FormField
        label="Time zone"
        value={timezone}
        disabled={busy}
        help="For example Asia/Phnom_Penh."
        onChange={(event: ChangeEvent<HTMLInputElement>) =>
          setTimezone(event.target.value)
        }
      />
      <FormField
        as="select"
        label="Fee rule"
        value={feeLane}
        disabled={busy}
        help={FEE_LANE_HELP[feeLane]}
        options={COUNTRY_FEE_LANES.map((lane) => ({
          value: lane,
          label: FEE_LANE_WORDS[lane],
        }))}
        onChange={(event: ChangeEvent<HTMLSelectElement>) => {
          const lane = event.target.value as CountryFeeLane;
          setFeeLane(lane);
          if (lane !== "USD") setOpenNow(false);
        }}
      />
      <div className="flex flex-col gap-1">
        <label className="flex cursor-pointer items-start gap-2.5">
          <input
            type="checkbox"
            checked={opening}
            disabled={busy || !canOpenNow}
            aria-describedby={openHelpId}
            onChange={(event) => setOpenNow(event.target.checked)}
            className={CHECKBOX}
          />
          <span className="text-ggc-body text-ggc-ink">
            Open to new sign-ups now
          </span>
        </label>
        <p
          id={openHelpId}
          className="text-ggc-caption text-ggc-ink-muted m-0 pl-7"
        >
          {OPEN_NOW_HELP[feeLane]}
        </p>
      </div>
      {/* Always in the panel, so a screen reader hears the add start; the
          button already says Adding… on screen. */}
      <p role="status" className="sr-only">
        {busy ? `Adding ${name.trim()}…` : ""}
      </p>
      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}
    </DetailPanel>
  );
}
