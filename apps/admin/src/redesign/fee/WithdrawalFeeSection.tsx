"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { COMMON_CURRENCIES } from "@/data/feeRegionPresets";
import apiClient from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { cryptoRandomBase36 } from "@/lib/securityPrimitives";
import type { ResponseFee } from "@/types/api";

import Button, { IconButton } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import FormField, { type FormFieldOption } from "../ui/FormField";
import Notice from "../ui/Notice";
import TickConfirm from "../ui/TickConfirm";
import FeeSection from "./FeeSection";
import FeeValues from "./FeeValues";
import {
  AMOUNT_RULE,
  MINIMUM_RULE,
  countryName,
  countryOptions,
  hasWithdrawalErrors,
  moneyLabel,
  newCountryDraft,
  toWithdrawalDraft,
  validateWithdrawal,
  withdrawalChangeLines,
  withdrawalPayload,
  type CountryDraft,
  type FeeStructure,
  type WithdrawalDraft,
} from "./feeModel";

type Props = {
  fee: FeeStructure;
  canEdit: boolean;
  editing: boolean;
  editBlockedReason?: string;
  onEdit: () => void;
  onCancel: () => void;
  onSaved: (message: string, saved: ResponseFee | null) => void;
};

/** Page 8A/8C: the withdrawal default and the per-country table. */
export default function WithdrawalFeeSection(props: Props) {
  const { fee, canEdit, editing, editBlockedReason, onEdit } = props;
  return (
    <FeeSection
      title="Withdrawal fee"
      description={
        editing
          ? "Saving changes what members pay from their next withdrawal. Requests already sent keep their fee."
          : "What a member pays to cash out, and the smallest amount they can cash out."
      }
      canEdit={canEdit}
      editing={editing}
      onEdit={onEdit}
      editBlockedReason={editBlockedReason}
    >
      {editing ? <WithdrawalEditor {...props} /> : <WithdrawalView fee={fee} />}
    </FeeSection>
  );
}

function WithdrawalView({ fee }: { fee: FeeStructure }) {
  const { currency } = fee.withdrawal;
  const columns: DataTableColumn<FeeStructure["countries"][number]>[] = [
    {
      key: "country",
      header: "Country",
      width: "minmax(0, 1fr)",
      cell: (row) => <TextCell strong>{countryName(row.countryCode)}</TextCell>,
    },
    {
      key: "currency",
      header: "Currency",
      width: "120px",
      cell: (row) => <TextCell>{row.currency.toUpperCase()}</TextCell>,
    },
    {
      key: "fee",
      header: "Withdrawal fee",
      width: "160px",
      type: "money",
      cell: (row) => (
        <TextCell>{moneyLabel(row.feeWithdraw, row.currency)}</TextCell>
      ),
    },
    {
      key: "minimum",
      header: "Minimum withdrawal",
      width: "180px",
      type: "money",
      cell: (row) => (
        <TextCell>{moneyLabel(row.minimumWithdraw, row.currency)}</TextCell>
      ),
    },
  ];
  const count = fee.countries.length;
  return (
    <>
      <FeeValues
        items={[
          {
            label: "Default fee",
            value: moneyLabel(fee.withdrawal.fee, currency),
            sub: "Charged each time a member cashes out.",
          },
          {
            label: "Default minimum",
            value: moneyLabel(fee.withdrawal.minimum, currency),
            sub: "The smallest amount in one request.",
          },
          {
            label: "Used by",
            value: "Countries without their own row",
            sub: `In ${currency}.`,
          },
        ]}
      />
      <DataTable
        title="Countries"
        columns={columns}
        rows={fee.countries}
        rowKey={(row) => row.id}
        minWidth={560}
        stacked={{
          title: (row) => countryName(row.countryCode),
          // The country cell is the card's name: no More details for it.
          titleColumn: "country",
          facts: ["currency", "fee", "minimum"],
        }}
      />
      <p className="text-ggc-caption text-ggc-ink-faint m-0">
        {count === 1
          ? "1 country has its own fee and minimum."
          : `${count} countries have their own fee and minimum.`}{" "}
        Every other country uses the default.
      </p>
    </>
  );
}

function newRowKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `r-${Date.now()}-${cryptoRandomBase36(9)}`;
}

function currencyOptions(...current: string[]): FormFieldOption[] {
  const codes = new Set<string>(COMMON_CURRENCIES);
  for (const code of current) if (code) codes.add(code);
  return [...codes].map((code) => ({ value: code, label: code }));
}

/** Invalid only once something is typed; an empty field shows its rule in the plain look. */
function look(text: string, error: string | undefined) {
  return error && text.trim() !== "" ? "invalid" : "default";
}

function WithdrawalEditor({ fee, onCancel, onSaved }: Props) {
  const [draft, setDraft] = useState<WithdrawalDraft>(() =>
    toWithdrawalDraft(fee),
  );
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const lastAdded = useRef<string | null>(null);
  // The new row's country takes focus once, on the render that adds it. The
  // table remounts as cards when the window crosses 768px (#5707 S12), and
  // autoFocus would take focus again from the field that had it.
  useEffect(() => {
    lastAdded.current = null;
  }, [draft.countries]);

  const errors = useMemo(() => validateWithdrawal(draft), [draft]);
  const invalid = hasWithdrawalErrors(errors);
  const changes = useMemo(
    () => withdrawalChangeLines(fee, draft),
    [fee, draft],
  );
  const changed = changes.length > 0;
  const allCountries = useMemo(
    () => [{ value: "", label: "Pick a country" }, ...countryOptions()],
    [],
  );
  // Unsaved rows by number, so two new rows never share a label or a card
  // name (#5707 S12).
  const newRowNumbers = useMemo(() => {
    const numbers = new Map<string, number>();
    for (const row of draft.countries) {
      if (!row.source) numbers.set(row.key, numbers.size + 1);
    }
    return numbers;
  }, [draft.countries]);
  const newRowName = (row: CountryDraft) =>
    `new row ${newRowNumbers.get(row.key) ?? 1}`;
  // How many rows hold each country: a new row may pick one already listed.
  const countryRows = useMemo(() => {
    const seen = new Map<string, number>();
    for (const row of draft.countries) {
      if (row.countryCode) {
        seen.set(row.countryCode, (seen.get(row.countryCode) ?? 0) + 1);
      }
    }
    return seen;
  }, [draft.countries]);
  /**
   * A row's name in labels: its country, or "new row 1" before one is
   * picked. A new row whose country another row holds adds "new row 1", so
   * no two fields share a label; a saved row keeps its plain name.
   */
  const nameOf = (row: CountryDraft) => {
    if (!row.countryCode) return newRowName(row);
    const country = countryName(row.countryCode);
    return !row.source && (countryRows.get(row.countryCode) ?? 0) > 1
      ? `${country}, ${newRowName(row)}`
      : country;
  };

  const setRow = (key: string, patch: Partial<CountryDraft>) =>
    setDraft((current) => ({
      ...current,
      countries: current.countries.map((row) =>
        row.key === key ? { ...row, ...patch } : row,
      ),
    }));

  const removeRow = (key: string) => {
    setOpenMenu(null);
    setDraft((current) => ({
      ...current,
      countries: current.countries.filter((row) => row.key !== key),
    }));
  };

  const addRow = () => {
    const key = newRowKey();
    lastAdded.current = key;
    setDraft((current) => ({
      ...current,
      countries: [...current.countries, newCountryDraft(key)],
    }));
  };

  async function save() {
    if (invalid || !changed) return;
    setSaving(true);
    setFailure(null);
    try {
      const saved = await apiClient.patchFee(fee.id, withdrawalPayload(draft));
      onSaved(
        changes.length === 1
          ? `You changed the withdrawal fees: ${changes[0]}. Members pay the new fees from their next withdrawal.`
          : `You saved ${changes.length} withdrawal fee changes. Members pay the new fees from their next withdrawal.`,
        saved && typeof saved === "object" && "_id" in saved ? saved : null,
      );
    } catch (error) {
      setFailure(
        getApiErrorMessage(error, "The server did not accept the change."),
      );
      setAttempt((value) => value + 1);
    } finally {
      setSaving(false);
    }
  }

  const columns: DataTableColumn<CountryDraft>[] = [
    {
      key: "country",
      header: "Country",
      width: "minmax(0, 1fr)",
      cell: (row) => {
        const rowErrors = errors.countries[row.key];
        if (row.source) {
          return (
            <span className="flex min-w-0 flex-col gap-0.5">
              <TextCell strong>{countryName(row.countryCode)}</TextCell>
              {rowErrors?.country ? (
                <span className="text-ggc-caption text-ggc-danger">
                  {rowErrors.country}
                </span>
              ) : null}
            </span>
          );
        }
        return (
          <FormField
            as="select"
            label={`Country for ${newRowName(row)}`}
            hideLabel
            options={allCountries}
            value={row.countryCode}
            autoFocus={lastAdded.current === row.key}
            onChange={(event) =>
              setRow(row.key, { countryCode: event.target.value })
            }
            state={look(row.countryCode, rowErrors?.country)}
            help={rowErrors?.country}
          />
        );
      },
    },
    {
      key: "currency",
      header: "Currency",
      width: "120px",
      cell: (row) => (
        <FormField
          as="select"
          label={`Currency for ${nameOf(row)}`}
          hideLabel
          options={currencyOptions(row.currency)}
          value={row.currency}
          onChange={(event) =>
            setRow(row.key, { currency: event.target.value })
          }
        />
      ),
    },
    {
      key: "fee",
      header: "Withdrawal fee",
      width: "160px",
      cell: (row) => {
        const error = errors.countries[row.key]?.fee;
        return (
          <FormField
            label={`Withdrawal fee for ${nameOf(row)}`}
            hideLabel
            inputMode="decimal"
            autoComplete="off"
            value={row.fee}
            onChange={(event) => setRow(row.key, { fee: event.target.value })}
            state={look(row.fee, error)}
            help={error && row.fee.trim() !== "" ? error : `In ${row.currency}`}
          />
        );
      },
    },
    {
      key: "minimum",
      header: "Minimum withdrawal",
      width: "180px",
      cell: (row) => {
        const error = errors.countries[row.key]?.minimum;
        return (
          <FormField
            label={`Minimum withdrawal for ${nameOf(row)}`}
            hideLabel
            inputMode="decimal"
            autoComplete="off"
            value={row.minimum}
            onChange={(event) =>
              setRow(row.key, { minimum: event.target.value })
            }
            state={look(row.minimum, error)}
            help={error && row.minimum.trim() !== "" ? error : MINIMUM_RULE}
          />
        );
      },
    },
    {
      key: "action",
      header: "Action",
      hideHeader: true,
      width: "112px",
      cell: (row) => {
        const name = countryName(row.countryCode);
        if (!row.source) {
          return (
            <IconButton
              label={`Remove ${newRowName(row)}`}
              icon="close"
              size={36}
              onClick={() => removeRow(row.key)}
            />
          );
        }
        const open = openMenu === row.key;
        return (
          <span className="flex flex-col items-start gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              trailingIcon="chevronDown"
              aria-expanded={open}
              aria-label={`Action for ${name}`}
              onClick={() => setOpenMenu(open ? null : row.key)}
            >
              Action
            </Button>
            {open ? (
              <Button
                variant="dangerOutline"
                size="sm"
                aria-label={`Remove ${name}`}
                onClick={() => removeRow(row.key)}
              >
                Remove
              </Button>
            ) : null}
          </span>
        );
      },
    },
  ];

  const currency = draft.currency;
  return (
    <div className="flex flex-col gap-4">
      {failure ? (
        <Notice tone="rule">{`The withdrawal fees were not saved: ${failure}`}</Notice>
      ) : null}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] items-start gap-4">
        <FormField
          label={`Default fee (${currency})`}
          inputMode="decimal"
          autoComplete="off"
          value={draft.fee}
          onChange={(event) =>
            setDraft((current) => ({ ...current, fee: event.target.value }))
          }
          state={look(draft.fee, errors.fee)}
          help={
            errors.fee && draft.fee.trim() !== ""
              ? errors.fee
              : "Charged each time a member cashes out."
          }
        />
        <FormField
          label={`Default minimum (${currency})`}
          inputMode="decimal"
          autoComplete="off"
          value={draft.minimum}
          onChange={(event) =>
            setDraft((current) => ({
              ...current,
              minimum: event.target.value,
            }))
          }
          state={look(draft.minimum, errors.minimum)}
          help={
            errors.minimum && draft.minimum.trim() !== ""
              ? errors.minimum
              : `${MINIMUM_RULE}.`
          }
        />
        <FormField
          as="select"
          label="Default currency"
          options={currencyOptions(currency)}
          value={currency}
          onChange={(event) =>
            setDraft((current) => ({
              ...current,
              currency: event.target.value,
            }))
          }
          help="For countries without their own row."
        />
      </div>
      <DataTable
        title="Countries"
        columns={columns}
        rows={draft.countries}
        rowKey={(row) => row.key}
        isHighlighted={(row) => row.source === null}
        minWidth={760}
        stacked={{
          title: (row) =>
            row.countryCode
              ? countryName(row.countryCode)
              : `New row ${newRowNumbers.get(row.key) ?? 1}`,
          // A new row may pick a country already listed (the check says so).
          tieBreak: (row) => (row.source ? "saved" : newRowName(row)),
          // The country is a fact too: a new row's country is a select.
          facts: ["country", "currency", "fee", "minimum"],
          action: "action",
        }}
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button variant="textStrong" icon="plus" onClick={addRow}>
          Add a country
        </Button>
        <span className="text-ggc-caption text-ggc-ink-faint">
          The fee and minimum are in each country&apos;s own currency. Remove a
          country from its Action menu. {AMOUNT_RULE}.
        </span>
      </div>
      {errors.form ? (
        <p role="alert" className="text-ggc-caption text-ggc-danger m-0">
          {errors.form}
        </p>
      ) : null}
      {changed ? (
        <div className="rounded-ggc-xl border-ggc-line bg-ggc-subtle flex flex-col gap-1 border px-4 py-3">
          <span className="text-ggc-body text-ggc-ink font-medium">
            {changes.length === 1
              ? "1 change to save"
              : `${changes.length} changes to save`}
          </span>
          <ul className="text-ggc-body text-ggc-ink m-0 flex list-disc flex-col gap-0.5 pl-5 tabular-nums">
            {changes.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <TickConfirm
        mode="unlocks"
        text="I checked these changes. Members pay the new fees from their next withdrawal."
        actionLabel={saving ? "Saving…" : "Save withdrawal fees"}
        onAction={() => void save()}
        resetKey={`${JSON.stringify(draft)}|${attempt}`}
        onClear={onCancel}
        clearLabel="Cancel"
        disabled={invalid || !changed || saving}
      />
    </div>
  );
}
