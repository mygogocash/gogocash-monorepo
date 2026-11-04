"use client";

import { useState } from "react";

import { formatDate } from "@/lib/dateFormat";
import {
  useProgrammeRules,
  useRecordProgrammeRules,
  type ProgrammeRulesView,
} from "@/lib/api/programmeRulesApi";
import { cashbackAllowedAnswer } from "@/lib/cashbackAllowed";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  CASHBACK_RULE_LABEL,
  allowedNeedsNote,
  bangkokToday,
  methodLabels,
  programmeRulesStatusLines,
} from "@/lib/programmeRules";
import type { Offer } from "@/types/api";

import FormField from "../../ui/FormField";
import KeyValueList from "../../ui/KeyValueList";
import { ErrorLine, SectionHead } from "../parts";
import { cashbackAllowedBody, parseDisplayDate } from "./fields";
import { patchOffer } from "./patchOffer";
import SectionActions, { type SectionEdit } from "./SectionActions";

type Choice = "" | "allowed" | "prohibited";

function choicesFrom(view: ProgrammeRulesView): Record<string, Choice> {
  const source = view.current ?? view.partner_terms;
  const choices: Record<string, Choice> = {};
  for (const method of view.methods) {
    choices[method.key] = source?.prohibited_methods.includes(method.key)
      ? "prohibited"
      : source?.allowed_methods.includes(method.key)
        ? "allowed"
        : "";
  }
  return choices;
}

function safeHttp(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") {
      return url.toString();
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Program rules. Called from ProgramPage. GET/POST
 * /admin/programme-rules/offer/:id, then PATCH cashback_allowed so the live
 * switch and approval see the same answer.
 */
export default function RulesSection({
  offer,
  edit,
}: {
  offer: Offer;
  edit: SectionEdit;
}) {
  const rules = useProgrammeRules(offer._id);
  const record = useRecordProgrammeRules(offer._id);
  const view = rules.data ?? null;
  const [cashback, setCashback] = useState<Choice>("");
  const [choices, setChoices] = useState<Record<string, Choice>>(() =>
    view ? choicesFrom(view) : {},
  );
  const [source, setSource] = useState(() => view?.current?.source_url ?? "");
  const [checkedOn, setCheckedOn] = useState(() =>
    formatDate(bangkokToday(), ""),
  );
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (!view) return;
    if (cashback !== "allowed" && cashback !== "prohibited") {
      setError("Choose whether the partner allows cashback.");
      return;
    }
    const day = parseDisplayDate(checkedOn);
    if (!day) {
      setError("Checked on uses dd/mm/yyyy.");
      return;
    }
    if (!source.trim()) {
      setError("Add the partner's terms page.");
      return;
    }
    if (cashback === "allowed" && allowedNeedsNote(view) && !note.trim()) {
      setError(
        "The partner's terms read as prohibiting cashback. Add a note to record Allowed.",
      );
      return;
    }
    const keys = (choice: Choice) =>
      Object.entries(choices)
        .filter(([, value]) => value === choice)
        .map(([key]) => key);
    setError(null);
    try {
      await record.mutateAsync({
        allowed_methods: keys("allowed"),
        prohibited_methods: keys("prohibited"),
        cashback,
        source_url: source.trim(),
        checked_on: day,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      await patchOffer(offer._id, cashbackAllowedBody(cashback === "allowed"));
      edit.onSaved("Program rules saved.");
    } catch (failure) {
      setError(getApiErrorMessage(failure, "The rules could not be saved."));
    }
  };

  const current = view?.current ?? null;
  const lines = view ? programmeRulesStatusLines(view) : [];
  const answered = cashbackAllowedAnswer(offer.cashback_allowed);

  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby="program-rules-title"
    >
      <SectionHead
        id="program-rules-title"
        title="Program rules"
        description="The promotion methods the partner allows, from its terms."
        actions={
          view ? (
            <SectionActions
              title="Program rules"
              editing={edit.open}
              canEdit={edit.canEdit}
              blocked={edit.blocked}
              blockedReason={edit.blockedReason}
              saving={record.isPending}
              saveLabel="Save rules"
              onEdit={edit.onEdit}
              onCancel={edit.onClose}
              onSave={() => void save()}
            />
          ) : null
        }
      />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {rules.isError ? (
        <ErrorLine>
          {getApiErrorMessage(
            rules.error,
            "Program rules could not be loaded.",
          )}
        </ErrorLine>
      ) : null}
      {rules.isPending ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">Loading rules…</p>
      ) : null}
      {view && edit.open ? (
        <div className="rounded-ggc-xl border-ggc-accent flex flex-col gap-4 border px-4 py-4">
          <FormField
            label="Partner allows cashback"
            as="select"
            value={cashback}
            options={[
              { value: "", label: "Choose" },
              { value: "allowed", label: "Allowed" },
              { value: "prohibited", label: "Prohibited" },
            ]}
            onChange={(event) =>
              setCashback(
                event.target.value === "allowed" ||
                  event.target.value === "prohibited"
                  ? event.target.value
                  : "",
              )
            }
            help="Needed to go live. This save also stores the answer on the program."
          />
          <FormField
            label="Checked on"
            value={checkedOn}
            placeholder="dd/mm/yyyy"
            onChange={(event) => setCheckedOn(event.target.value)}
          />
          <FormField
            label="Source"
            mono
            value={source}
            onChange={(event) => setSource(event.target.value)}
            help="The partner's terms page."
          />
          <FormField
            label="Note"
            optional
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          {view.methods.map((method) => (
            <FormField
              key={method.key}
              label={method.label}
              as="select"
              value={choices[method.key] ?? ""}
              options={[
                { value: "", label: "Not stated" },
                { value: "allowed", label: "Allowed" },
                { value: "prohibited", label: "Prohibited" },
              ]}
              onChange={(event) =>
                setChoices((prev) => ({
                  ...prev,
                  [method.key]:
                    event.target.value === "allowed" ||
                    event.target.value === "prohibited"
                      ? event.target.value
                      : "",
                }))
              }
            />
          ))}
        </div>
      ) : null}
      {view && !edit.open ? (
        <KeyValueList
          labelWidth={170}
          parts={[
            {
              items: [
                {
                  label: "Partner allows cashback",
                  value: current
                    ? CASHBACK_RULE_LABEL[current.cashback]
                    : answered == null
                      ? "Not answered"
                      : answered
                        ? "Allowed"
                        : "Prohibited",
                },
                {
                  label: "Checked on",
                  value: current?.checked_on
                    ? formatDate(current.checked_on)
                    : "—",
                },
                {
                  label: "Source",
                  value: current?.source_url
                    ? (safeHttp(current.source_url) ?? current.source_url)
                    : "—",
                  mono: Boolean(current?.source_url),
                },
                {
                  label: "Allowed",
                  value: current
                    ? methodLabels(current.allowed_methods, view.methods) ||
                      "None"
                    : "—",
                },
                {
                  label: "Prohibited",
                  value: current
                    ? methodLabels(current.prohibited_methods, view.methods) ||
                      "None"
                    : "—",
                },
              ],
            },
          ]}
        />
      ) : null}
      {lines.length > 0 && !edit.open ? (
        <ul className="text-ggc-body text-ggc-ink-muted m-0 flex list-none flex-col gap-1 p-0">
          {lines.map((line) => (
            <li key={line.text}>{line.text}</li>
          ))}
        </ul>
      ) : null}
      {!rules.isPending && !rules.isError && !view ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Program rules are not available for this program.
        </p>
      ) : null}
    </section>
  );
}
