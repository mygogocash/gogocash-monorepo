"use client";

import { formatDate } from "@/lib/dateFormat";

import type { QuestWinnerGate, QuestWinnerGateState } from "./questWinnerGate";

/**
 * The way into the winner list: ONE button, sitting below the three setup
 * steps.
 *
 * It is deliberately not a fourth step. The rail above is a set of things an
 * operator fills in before a quest runs; this is the one thing they read after
 * it has, and nothing on it can be edited. Rendering it as a peer of the three
 * would say "there is a fourth form to complete", and the operator would go
 * looking for the fields.
 *
 * It is also deliberately not a heading, a sentence, a button and a coloured
 * box. That was four things to read before you knew whether you could act. One
 * button that colours and words itself is the same information in one glance.
 *
 * The button is never disabled. What the gate withholds is the winners'
 * contact details, not the screen — an operator who cannot open the list has
 * no way to find out that the round is still settling, which is exactly the
 * thing they came to learn.
 */

/**
 * Two icons, one question: is this round finished?
 *
 * The hourglass covers every state where the answer is still moving — a round
 * that has not started, one still running, and one that has ended but is still
 * taking late approvals. The trophy appears only when the list is safe to read
 * as an answer, so the icon says the same thing as the colour and the words
 * rather than adding a third, competing signal.
 */
const WAITING = "⏳";
const FINISHED = "🏆";

/**
 * State lives in the icon and the tint, not in the words' colour.
 *
 * The admin design set carries no light-mode shade of amber or green, so a
 * coloured heading could not have a readable dark-mode pair without inventing
 * one. Neutral text on a tinted card says the same thing and stays legible in
 * both themes.
 */
const BOX: Record<QuestWinnerGateState, string> = {
  not_started:
    "border-gray-200 bg-gray-50 hover:border-gray-300 dark:border-gray-800 dark:bg-white/[0.02] dark:hover:border-gray-700",
  running:
    "border-amber-200 bg-amber-50 hover:border-amber-300 dark:border-amber-900/50 dark:bg-amber-950/30 dark:hover:border-amber-800",
  settling:
    "border-amber-200 bg-amber-50 hover:border-amber-300 dark:border-amber-900/50 dark:bg-amber-950/30 dark:hover:border-amber-800",
  final:
    "border-emerald-200 bg-emerald-50 hover:border-emerald-300 dark:border-emerald-800 dark:bg-emerald-950/30 dark:hover:border-emerald-700",
  paid: "border-gray-200 bg-gray-50 hover:border-gray-300 dark:border-gray-800 dark:bg-white/[0.02] dark:hover:border-gray-700",
};
export default function QuestWinnerEntry({
  gate,
  active,
  onOpen,
}: {
  gate: QuestWinnerGate;
  active: boolean;
  onOpen: () => void;
}) {
  const box = BOX[gate.state];
  const detail = gate.opensAt
    ? `${gate.body} Opens ${formatDate(gate.opensAt)}.`
    : gate.body;

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={active ? "page" : undefined}
      className={`focus-visible:ring-brand-500/40 flex w-full items-center gap-3 rounded-xl border p-3.5 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none ${box} ${
        active ? "ring-brand-500/30 ring-2" : ""
      }`}
    >
      <span aria-hidden="true" className="text-head-md flex-none leading-none">
        {gate.open ? FINISHED : WAITING}
      </span>
      <span className="min-w-0">
        <span className="text-head-sm block font-semibold text-gray-900 dark:text-white">
          {gate.title}
        </span>
        <span className="text-head-sm-desc mt-0.5 block text-gray-600 dark:text-gray-400">
          {detail}
        </span>
      </span>
      <span
        aria-hidden="true"
        className="text-head-md ml-auto flex-none leading-none text-gray-600 dark:text-gray-400"
      >
        ›
      </span>
    </button>
  );
}
