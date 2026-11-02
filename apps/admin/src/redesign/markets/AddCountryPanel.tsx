"use client";

import { COUNTRY_FEE_LANES, type CountryFeeLane } from "@gogocash/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ChangeEvent } from "react";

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
 */

const FEE_LANE_WORDS: Record<CountryFeeLane, string> = {
  USD: "Uses the US dollar rule",
  THB: "Uses the Thai baht rule",
};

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
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [timezone, setTimezone] = useState("Asia/Bangkok");
  const [feeLane, setFeeLane] = useState<CountryFeeLane>("USD");
  const [openNow, setOpenNow] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      if (!openNow) return { openError: null };
      try {
        await setMarketSwitch({ market: code, launched: true });
        return { openError: null };
      } catch (failure) {
        return {
          openError: getApiErrorMessage(failure, "the server did not answer."),
        };
      }
    },
    onSuccess: ({ openError }) => {
      void queryClient.invalidateQueries({ queryKey: MARKETS_OVERVIEW_KEY });
      const added = name.trim();
      onAdded({
        title: `Added ${added}`,
        text: !openNow
          ? "New sign-ups stay closed until you open them."
          : openError
            ? `It was not opened: ${openError}`
            : "New sign-ups are open there.",
      });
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
        Adds the country to the list. It does not build a new app, add a payout
        method or ship a language.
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
            : "Two letters, for example KH."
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
        options={COUNTRY_FEE_LANES.map((lane) => ({
          value: lane,
          label: FEE_LANE_WORDS[lane],
        }))}
        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
          setFeeLane(event.target.value as CountryFeeLane)
        }
      />
      <label className="flex cursor-pointer items-start gap-2.5">
        <input
          type="checkbox"
          checked={openNow}
          disabled={busy}
          onChange={(event) => setOpenNow(event.target.checked)}
          className={CHECKBOX}
        />
        <span className="text-ggc-body text-ggc-ink">
          Open to new sign-ups now
        </span>
      </label>
      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}
    </DetailPanel>
  );
}
