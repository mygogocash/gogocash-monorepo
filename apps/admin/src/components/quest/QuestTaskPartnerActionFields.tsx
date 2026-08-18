"use client";

/**
 * Partner-action editor fields (#1060 Phase 10 — admin surface).
 *
 * Self-contained on purpose: Phase 8 is landing the full `partner_action`
 * task-type end-to-end in parallel, and touching `QuestTable.tsx` broadly
 * here would create a needless merge. The parent renders this component in a
 * single conditional; everything else — layout, validation-facing normal-
 * ization, admin-facing copy about the S2S completion rule — lives here.
 *
 * The completion-rule copy is the load-bearing part: the customer's click on
 * a partner deeplink is telemetry, not credit. Only a partner S2S event at
 * `POST /partner/v1/events`, matched by `(partner_key, action_key)` and the
 * customer's `user_identities` row, mints the task. Admins who conflate the
 * two would build reward campaigns that pay every click.
 */

type PartnerActionFieldsValue = {
  partner_key: string;
  action_key: string;
};

const HELPER_ID_SUFFIX = "-partner-action-helper";

export function QuestTaskPartnerActionFields({
  idPrefix,
  disabled = false,
  value,
  onChange,
}: {
  idPrefix: string;
  disabled?: boolean;
  value: PartnerActionFieldsValue;
  onChange: (next: PartnerActionFieldsValue) => void;
}) {
  const partnerKeyId = `${idPrefix}-partner-key`;
  const actionKeyId = `${idPrefix}-action-key`;
  const helperId = `${idPrefix}${HELPER_ID_SUFFIX}`;

  return (
    <div className="col-span-full space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor={partnerKeyId}
            className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
          >
            Partner key
          </label>
          <input
            id={partnerKeyId}
            aria-label="Partner key"
            aria-describedby={helperId}
            type="text"
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="minipay"
            disabled={disabled}
            value={value.partner_key ?? ""}
            onChange={(event) => {
              // React nulls event.currentTarget after the handler returns;
              // capture the value SYNCHRONOUSLY the way the sibling spend-
              // target and completion-rule fields already do in QuestTable.
              const nextRaw = event.target.value;
              // Normalize casing so the admin can't accidentally save
              // `MiniPay` — the registry canonicalises `partner_key` to
              // lowercase kebab, and a mismatch would silently produce a
              // task the API refuses to load.
              const nextPartnerKey = nextRaw.toLowerCase();
              onChange({
                partner_key: nextPartnerKey,
                action_key: value.action_key ?? "",
              });
            }}
            className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-700 dark:bg-gray-900 dark:text-white/90"
          />
        </div>
        <div>
          <label
            htmlFor={actionKeyId}
            className="mb-1 block text-xs font-medium text-gray-500 dark:text-gray-400"
          >
            Action key
          </label>
          <input
            id={actionKeyId}
            aria-label="Action key"
            aria-describedby={helperId}
            type="text"
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="signup"
            disabled={disabled}
            value={value.action_key ?? ""}
            onChange={(event) => {
              const nextRaw = event.target.value;
              const nextActionKey = nextRaw.toLowerCase();
              onChange({
                partner_key: value.partner_key ?? "",
                action_key: nextActionKey,
              });
            }}
            className="h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-sm disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-700 dark:bg-gray-900 dark:text-white/90"
          />
        </div>
      </div>
      <p
        id={helperId}
        className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200"
      >
        <span className="font-semibold">Completion rule:</span> a customer
        clicking through to the partner does{" "}
        <span className="font-semibold">not</span> complete this task on its
        own. The task only mints when the partner posts a matching
        server-to-server event at{" "}
        <code className="rounded bg-amber-100 px-1 py-0.5 text-[11px] dark:bg-amber-500/20">
          POST /partner/v1/events
        </code>{" "}
        with these <em>partner_key</em> / <em>action_key</em> values. Confirm
        with the partner that they emit these keys before enabling the task.
      </p>
    </div>
  );
}
