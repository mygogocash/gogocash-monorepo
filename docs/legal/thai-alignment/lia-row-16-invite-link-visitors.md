# Legitimate interest assessment — row 16, invite-link visitors

**Controller:** GOGO HOLDING Limited Partnership, registration `0323568000161`
**Processing:** Privacy Notice 3.3, section 4.8 and row 16 of section 6
**Legal basis assessed:** legitimate interest, PDPA section 24(5). The timed
step trail is not covered here: it relies on consent (section 19), the same
consent as row 7.
**Status:** working draft for founder and counsel sign-off. Counsel confirmation
pending.
**First recorded:** 22 October 2026 (part of #2819)
**Next scheduled review:** on any trigger in section 8.

This file is the written assessment the Privacy Notice relies on when it lists
row 16 under legitimate interest and offers members a summary of it. It is not
legal advice. Every fact below is sourced to the repository, and every legal
statement is marked with how well it is sourced. Counsel fills the `‹‹…››`
markers. The pre-commit placeholder gate allows them in this directory.

## 1. The processing

When someone opens a GoGoCash invitation link without an account, the API keeps
one record per invitation per device (`apps/api/src/user/referral-visit.ts`,
schema `apps/api/src/user/schemas/referral-visit.schema.ts`). The record holds:

| Field | What it is | Source |
| --- | --- | --- |
| Invitation code and link type | Identifies the inviting member; standard, older format, or LINE | `referral-visit.schema.ts` |
| Visitor code (`view_id`) | One-way HMAC of the install's privacy-choice ID. The privacy-choice ID itself is not stored | `referral-view-id.ts` |
| Device type | One word from a fixed list. The user-agent is read only to pick the word and is not kept | `referral-device.ts` (`REFERRAL_VISIT_DEVICES`) |
| Steps reached | Link opened, inviter matched, cookie banner shown, declined or accepted, sign-up started | `REFERRAL_VISIT_STEPS` |
| Analytics choice | Whether product analytics was allowed | `referral-visit.schema.ts` |
| First and last activity | Two timestamps | `referral-visit.schema.ts` |
| Step trail | Time of each step, latest 50, **only with analytics consent** | `REFERRAL_VISIT_TRAIL_CAP = 50` |

Not collected: name, email, phone number, IP address, full browser details.

After sign-up the same record gains up to four more steps: sign-up completed,
then phone number verified, first Cashback activation and first approved
Cashback (`REFERRAL_MEMBER_STEPS` in `referral-member-step.ts`). The server
writes these against the new member's account, never from a browser, and
Privacy Notice 4.8 names all three member steps. From that point the person is
a member, not a visitor, and the record is kept with the referral relationship
under row 1 (section 4, Retention). This assessment covers the visitor stage
only.

Two related stores hold nothing that identifies the visitor: an anonymous
link-open row (`referral-link-open.schema.ts`, deleted after
`REFERRAL_LINK_OPEN_RETENTION_DAYS = 90`) and daily step counts
(`referral-funnel-day.schema.ts`), which have no identifier.

Collection has been always on since #3101. The spec
`apps/api/src/legal-documents/privacy-notice-invite-visitors.spec.ts` pins the
notice to these fields, steps, the trail cap and the retention periods, so a
change to what is recorded fails CI until the notice changes with it.

## 2. Purpose test: is there a legitimate interest?

| Interest | Whose | Assessment |
| --- | --- | --- |
| Credit the inviting member when the invitee signs up, including when the invitation is lost between opening the link and signing up | GoGoCash and the inviting member | Real and current: the referral programme pays inviters, and without a server-side record a lost link means a member is not credited for a friend they actually brought in. |
| Check referral claims and prevent referral abuse, such as an existing member being credited as a new referral | GoGoCash and honest members | Real and current: the referral reconcile job (`referral-reconcile.service.ts`) reads these records together with referral claims. Fraud prevention is a recognised legitimate interest. ‹‹counsel: confirm the Thai PDPC position on fraud prevention as a s.24(5) interest››. |
| Find where invitations stop working | GoGoCash | Real but secondary. It is served by the totals admin staff see, not by any individual record. |

**Sourcing:** the facts are sourced to code. The characterisation as legitimate
interests is a reasoned position, not yet confirmed by counsel.

## 3. Necessity test: is this processing necessary for those purposes?

- **Consent would not work for the core purpose.** The record has to exist from
  the moment the link is opened so that a later sign-up can be credited. A
  visitor who declines cookies still expects their friend to be credited, and
  making the inviter's credit depend on a stranger's cookie choice would defeat
  the purpose. That is why the core record does not depend on consent. The one
  element that is not needed for the purpose, the timed step trail, is gated on
  consent.
- **Less intrusive options were taken.** The record holds a pseudonymous code
  (HMAC, not the raw ID), one device word instead of the user-agent, no IP
  address and no contact details. Admin views of people who have not signed up
  are totals only.
- **A link-only approach without a server record is not enough:** the
  invitation is lost whenever the visitor switches app, browser or install
  between opening the link and signing up, which is the case this record
  exists to recover (`referral-visit-conversion.ts`).

## 4. Balancing test: do the visitor's interests override?

| Factor | Finding |
| --- | --- |
| Reasonable expectations | The visitor chose to open a link a friend sent them, offering a reward for joining. Being recorded as that friend's invitee is within what a reasonable person would expect. ‹‹counsel: confirm›› |
| Nature of the data | Pseudonymous, no sensitive data under section 26, no contact details. |
| Impact | Low. No decision is made about the visitor; the record affects only whether the inviter is credited and whether a referral claim is upheld. |
| Visibility | The inviting member does not see the record. Staff see totals only until the visitor signs up. |
| Sharing | Not shared with analytics, advertising or other third parties. Hosted on Railway as processor (Notice sections 10.1 and 11). |
| Retention | Deleted 90 days after the last activity if the visitor does not sign up (`REFERRAL_VIEW_RETENTION_DAYS = 90`). After sign-up it is kept with the referral relationship until the account is deleted (row 1). |
| Control | The visitor can see and delete the record at once under "Your invite visit" in the Privacy center, without an account (`referral-view-forget.ts`), or object under section 13 via `dpo@gogocash.co`. |
| Children | ‹‹counsel: confirm the minimum age position for invitees and whether a minor opening a link changes the balance›› |

**Position:** on the facts above, the visitor's interests and rights do not
override the legitimate interests in section 2, provided the safeguards in
section 5 hold. **Sourcing:** reasoned position, counsel confirmation pending.

## 5. Safeguards this assessment depends on

If any of these changes, the assessment must be reviewed (section 8).

1. No name, email, phone number, IP address or user-agent in the record.
2. The visitor code is a one-way HMAC; the raw privacy-choice ID is not stored.
3. The step trail is recorded only with analytics consent, capped at 50.
4. 90-day rolling deletion for visitors who do not sign up (TTL index
   `ttl_referral_visit` on `expires_at`).
5. A linked record never gets an expiry put back on it (#3834).
6. Admin views of people who have not signed up show totals only.
7. Self-service deletion without an account, in the Privacy center.
8. The notice-to-code pin spec stays in CI.

## 6. Conclusion

Legitimate interest (section 24(5)) is an appropriate basis for the core
invite-visit record in row 16, with the step trail on consent. ‹‹counsel:
confirm, or name the changes needed››.

## 7. Summary for members (to send on request)

When you open a GoGoCash invitation link without an account, we keep a small
record so the friend who invited you can be credited if you join, and so we can
check referral claims and stop abuse. It holds a pseudonymous code, your device
type as one word, the steps you reached and when you were last active. It holds
no name, contact details or IP address. Your friend cannot see it. We decided
this is a fair use of your data because it is what you would expect when you
open a friend's invitation, it has little effect on you, and you can delete it
at any time in the Privacy center. If you don't sign up, it is deleted 90 days
after your last activity.

## 8. Review triggers

- Any change to the fields, steps, trail cap or retention pinned by
  `privacy-notice-invite-visitors.spec.ts`.
- Showing individual visitor records to staff before sign-up, or to the
  inviting member.
- Sharing the record with any third party, or a new processor.
- Using the record for marketing or any purpose not in section 2.
- A PDPC guideline or decision on referral tracking or legitimate interest.

## 9. Sign-off

| Role | Name | Decision | Date |
| --- | --- | --- | --- |
| Founder | ‹‹name›› | ‹‹approve / changes›› | ‹‹date›› |
| Counsel | ‹‹name›› | ‹‹confirm / changes›› | ‹‹date›› |
