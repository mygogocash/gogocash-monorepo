# Support AI: draft replies in the Customer Inbox

## What it does

A customer writes on LINE, Messenger or in the app. A staff member opens the
chat in GGC admin → Customer inbox and presses **Draft with AI**. The AI
writes a reply. The staff member reads it, presses **Use draft**, edits it if
needed, and presses **Send**.

- The AI never sends anything. A person always sends.
- The AI can only read. It sees the member's orders, claims and withdrawals,
  plus our support facts (fees, minimums, times). It changes nothing.
- When it should not answer (the customer asks for a person, is angry or
  threatening, data can't be read, budget used up), it says **Hand to staff**
  and why, instead of a reply.
- Spending is capped: $50 a month by default. At the cap it stops calling the
  AI and hands every chat to staff.

**Before any auto-send:** the knowledge pack lets the AI answer "are you a
bot?" with the owner's line "แอดมินเป็นคนจริงๆค่ะ". That is only acceptable
because a person reads and sends every draft. If replies are ever sent without
a person, change that rule first so the AI hands this question to staff
instead of claiming to be human.

## Auto-send (not wired yet)

`support-ai-auto-send.ts` decides whether a draft may go out without a person
pressing Send. Nothing calls it yet, so every reply is still sent by staff.
It says yes only when `SUPPORT_AI_AUTO_SEND_ENABLED` is `1`, the question's
topic, tagged on the very message the draft answers, is named in
`SUPPORT_AI_AUTO_SEND_TOPICS`, the AI is sure, asks no re-check and hands
nothing to staff, the reply has at most 3 bubbles and does not say it is a
person, and the customer never asked "are you a bot?" or "are you human?" in
the thread. When it is wired, send all of a reply's bubbles and pictures in one
LINE call (owner, 4 Dec 2026).

## How to switch it on

Set these on the API service (keys go in secrets only, never in chat or code):

| Setting                      | Value                                                                                                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `SUPPORT_AI_DRAFTS_ENABLED`  | `1` (anything else = off)                                                                                                                     |
| `SUPPORT_AI_KNOWLEDGE_DIR`   | Folder holding `system_prompt.md` and `knowledge/*.md`                                                                                        |
| `SUPPORT_AI_PROVIDER`        | `anthropic`, `cloudflare` or `opencode` (default `anthropic`)                                                                                 |
| Key for that provider        | `anthropic`: `ANTHROPIC_API_KEY` · `cloudflare`: `CLOUDFLARE_AI_GATEWAY_URL` + `CLOUDFLARE_AI_GATEWAY_TOKEN` · `opencode`: `OPENCODE_API_KEY` |
| `SUPPORT_AI_MONTHLY_CAP_USD` | Optional. Whole dollars, default `50`                                                                                                         |
| `SUPPORT_AI_MODEL`           | Optional. Default is set in `support-ai-provider.ts`                                                                                          |

If anything is missing, the button doesn't appear and nothing is spent.

**To switch it off:** remove `SUPPORT_AI_DRAFTS_ENABLED`. Nothing else changes.

## Where things are

| What                                            | File                                                                                                                    |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| The two routes (read a draft, ask for one)      | `admin-support-ai.controller.ts`                                                                                        |
| Turns a chat into the AI's input                | `support-ai-inbox.ts`                                                                                                   |
| Calls the AI, runs its lookups, decides handoff | `support-ai-draft.engine.ts`                                                                                            |
| Which provider and key                          | `support-ai-provider.ts`                                                                                                |
| Monthly cap                                     | `support-ai-budget.ts`                                                                                                  |
| Facts the AI quotes (fees, times, form link)    | `support-ai-facts.ts`                                                                                                   |
| What the AI may look up                         | `support-ai-tools.ts`                                                                                                   |
| Saved drafts and spend (MongoDB and Postgres)   | `support-ai-store.*`                                                                                                    |
| The panel staff see                             | `apps/admin/src/components/customer-inbox/AiDraftPanel.tsx` and `apps/admin/src/redesign/customer-inbox/AiDraftBox.tsx` |

Saved drafts are deleted after 90 days (they hold customer text).

## What's left before go-live

1. Test the AI on 46 real past chats and fix wrong answers (needs the key).
2. Your team: move to Cloudflare + Neon, run the Postgres migration
   `0043_support_ai.sql` (check its number against other open migrations),
   then switch it on in preview, then production.
