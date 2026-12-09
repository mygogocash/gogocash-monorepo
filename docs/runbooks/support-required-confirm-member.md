# Confirm a member by hand when the app says "contact support" (`SUPPORT_REQUIRED`, #4417)

Before a member adds a new way to sign in, the app asks them to prove it is
them through a method the account already has (#3670, #4417). A member who has
no method that counts gets `SUPPORT_REQUIRED`, and the app sends them to
support. This runbook is support's written path for that case. The kill-switch
runbook requires it before `ADD_SIGN_IN_STEP_UP_ENABLED` or
`PHONE_ADD_STEP_UP_ENABLED` goes on (`knowledge/delivery/kill-switches.md`).

**Status: not ready. Do not use any step of this runbook yet, for any member.**
Admin email add/change is switched off (`ADMIN_EMAIL_SAVE_DISABLED`, #6335 Option A) until code changes 1 and 4 below ship.
It waits on every code change in "Before the switch goes on". Engineering
changes this line to **Status: ready** only when every code change below is in
production. Until then, keep
`ADD_SIGN_IN_STEP_UP_ENABLED` and `PHONE_ADD_STEP_UP_ENABLED` off. With both
off, the app never sends a member to support for this. If a member asks you to
add an email so that they can add a sign-in method, a phone or another payout
wallet, change nothing and escalate to engineering.

## What this check can and cannot prove

The step-up exists to stop someone who holds the member's unlocked app. Step 1
cannot tell that person apart from the member:

- the app shows a signed-in member their email, their orders and their
  withdrawals;
- a LINE account on the member's record may have been linked from Profile, and
  before the switch a Profile link needed no proof.

So step 1 only turns away strangers who do not hold the app. The account is
protected only by what the code changes below add: a 7-day wait before an email
an admin adds can sign in or prove anything, a notice to the member on a
channel they already had, and a record of who made the change. That is why
those changes must come first. For an account whose only channel is the app,
that alert reaches only whoever holds the app, so the 7-day wait is the only
protection.

## When a member gets it

Only while a step-up switch is on. Both are off by default:

- `ADD_SIGN_IN_STEP_UP_ENABLED=1`: linking Google or Facebook, an email and
  password, LINE, Telegram or a MiniPay wallet; changing the email; adding a
  first phone; and, for a member who signs in with a MiniPay wallet,
  withdrawing to another wallet.
- `PHONE_ADD_STEP_UP_ENABLED=1`: adding a first phone.

The member has none of these proofs (`stepUpMethods` in
`apps/api/src/auth/auth.service.ts`):

- a code sent to a verified email (a Google member's Gmail counts);
- their own password;
- a fresh sign-in through the account's main Facebook, phone, LINE or
  Telegram login (the phone login never counts for adding a phone);
- a signature by the account's main MiniPay wallet, where MiniPay is on.

A login linked from Profile never counts. An email or a password linked from
Profile counts only 7 days after it was linked.

The member reads one of these lines in the app:

- "For your safety, our support team will confirm it's you before you add a
  new way to sign in."
- "... before you add a phone number."
- "... before you change your email."
- "... before you withdraw to a different wallet."

## Rules

- Answer in admin **Customer inbox** only (`knowledge/product/customer-inbox.md`).
  Reply in the member's language.
- Never ask for a password, for a sign-in code, for a full bank account or card
  number, or for an ID document. This check does not need them, and each one
  adds risk and retention duties under the PDPA. The one code you may ask for is
  the contact code in step 3.
- Two different people take part. A support agent confirms (step 1), and an
  approver makes the change (step 3) only after that written confirmation. The
  API does not enforce this. It only refuses an admin whose own email is the
  member's current email (#3113).
- Keep a record outside the chat, because the member can read the chat: the
  date, the member id, the facts that matched, who confirmed, and who changed
  what. Use the team's support case log. Never use a GitHub issue, because it
  would hold member data.

## Step 1: confirm it is the member (support agent)

Use the admin read screens. At least two of these must match:

1. The chat comes from a LINE account on this member's record: the inbox shows
   **Linked by: LINE login**. "Signed in to the app" proves only that someone
   holds the app, so it does not count.
2. The member says the registered email or phone number exactly. Do not read it
   out to them first.
3. The member describes a recent order: the shop, the month and the order's
   status.
4. The member says the amount and the month of their last withdrawal.

Stop, and change nothing, when any of these is true:

- fewer than two facts match;
- someone asks for the member (a friend, a family member, a "shop");
- the member asks for an email change and a withdrawal close together, or
  pushes for speed;
- the member does not recognise a sign-in in **Login and tracking history**.
  That history has data only while `MEMBER_SIGN_IN_LOG_ENABLED=1`, so an empty
  one proves nothing.

Then use template 3 below. Write in the case log that you stopped, and why.

## Step 2: choose the way out

| The member's case | What happens next |
| --- | --- |
| They signed up with LINE and are using the website | Ask them to confirm with LINE in the GoGoCash phone app. Change nothing. |
| They linked an email or a password from Profile in the last 7 days. Every email-change request that reaches support is this case. | Change nothing. The link counts 7 days after it was made. Admin does not show that date, so ask them to try again 7 days after the day they linked it. |
| They have no verified email | An approver adds one by hand (step 3). Once code changes 1 and 4 ship, it can prove and sign in 7 days after the save. |
| They lost access to their email, or the account already holds the address but unverified | This is outside this runbook. Escalate to engineering. Step 3 cannot verify an address that the account already holds. |
| They sign in with MiniPay where MiniPay is off | Use the "no verified email" row. |

An admin cannot add a phone number, or link Google, Facebook, LINE, Telegram or
a wallet, for the member, and admin cannot send SMS codes. Once the added email
counts, the member adds the phone or the link themselves. Until code change 4
ships, the email an approver saves is itself a way to sign in. Admin does not
show how a member signs in (code change 5), so the LINE and MiniPay rows rest
on what the member says.

## Step 3: add an email by hand (approver)

This needs the `approver` role with the `withdraw:approve` permission. That is
the same tier as approving withdrawals, on purpose: whoever controls a member's
contacts can take over the account.

1. In admin, open **GoGoCash users** (`/users`), then the member, then **Profile
   details** and **Edit**. That opens the "Edit profile details" page, with
   its contact rows. The contact editor on a withdrawal's detail page does the
   same job.
2. Enter the email, then send the code. The code lasts 10 minutes and allows 5
   wrong tries. Each IP address can send 5 codes and check 10 codes a minute.
3. The member reads the code back to you in the chat. The code works once, for
   this member and this address, and it cannot sign anyone in. Until code
   change 3 ships, the code arrives in the generic sign-in email, which tells
   the member never to share it with GoGoCash staff.
4. Press **Verify**, then save within 30 minutes. If you save without Verify,
   the email is dropped.
5. Record the change (see "Rules").

What the save does:

- A first email signs no one out. Its email notice goes only to the new
  address; the app's Activity list also shows the change, with no push.
- Replacing or removing an email signs the member out on every device.
  Password logins tied to the old email stop working (#4406). Tell the member
  before you save.

## Cancel an email added by hand (approver)

When a member says, before the date the email starts to count, that they did
not ask for it, remove it at once, without the step 1 check, and record why.
Removing it signs the member out on every device. If admin refuses
(`LAST_SIGN_IN_METHOD`), escalate to engineering.

## Before the switch goes on: code changes

1. **An email an admin adds waits 7 days as a proof, like a Profile link, and
   the member is told at once.** Today `updateWithdrawUser`
   (`apps/api/src/withdraw/user-contact-otp.service.ts`) sets the email as
   verified without `email_linked_at`, so the email counts as a proof at once.
   Someone holding the app could pass step 1 and use that email right away to
   link their own Google login. A first email also signs no one out, and its
   email notice goes only to the new address, so the member may never hear of
   it. The save must also alert the member at once, outside the new address
   and the Activity list (for example a push to every device signed in to the
   account, or LINE). The Activity row the save already writes raises no alert
   and does not count.
2. **Each contact change writes a Platform Activity entry.**
   `POST /withdraw/update-withdraw-user` writes none today. Withdrawal
   approvals, payouts and erasures do (`appendRequired` in
   `apps/api/src/withdraw/`). Without it, nothing records which admin added a
   proof to an account.
3. **The contact code gets its own email.** Today it uses the generic code
   email, which is also the email for a sign-in code and for an `email_code`
   proof. That email says "never share it with anyone — not even GoGoCash
   staff". Members cannot tell the two codes apart, so asking for one teaches
   them to share the other. `sendMyCashbackLinkOtp` is an example of a
   separate template.
4. **An email an admin adds signs no one in for 7 days.** Today
   `FirebaseAuthGuard` (`apps/api/src/auth/firebase-auth.guard.ts`) resolves a
   Firebase sign-in to the account by its verified email whenever no account
   holds that login. Whoever holds the inbox saved in step 3 can make a Google
   login, or an email-and-password login they verify, for that address and use
   the account at once, with no proof and no wait, whatever code change 1 does.
   LINE sign-in also finds the account by that email and attaches the caller's
   LINE at once while `ADD_SIGN_IN_STEP_UP_ENABLED` is off (`signInLine` in
   `apps/api/src/auth/auth.service.ts`), so the change covers every path that
   finds an account by its email.
5. **Admin shows how the member signs in.** No admin member page lists the
   member's sign-in methods, linked logins or `email_linked_at` today; only
   **Member merge** lists sign-in methods. Until it does, step 1 cannot check a
   linked login, and step 2's LINE, MiniPay and 7-day rows rest on what the
   member says. When it ships, update this runbook in the same change: step 1
   stops when the member does not recognise a sign-in method or linked login
   that admin lists, and step 2 reads the LINE, MiniPay and 7-day rows from
   admin, not from what the member says.
6. **The member can cancel before the email counts.** The alert in code
   change 1 gives the date the email starts to count, and says that a reply in
   Customer inbox before then cancels it.

Also open: the reply templates are English only, and the Thai and Vietnamese
versions need a native review before use.

## Reply templates (English)

**1. Ask for the facts**

> Thank you for contacting GoGoCash support. To keep your account safe, we
> need to confirm it is you before you can add a new way to sign in. Please
> reply with:
> 1. the email or phone number you registered with;
> 2. one recent order: the shop, the month and its status;
> 3. if you have withdrawn before, the amount and month of your last withdrawal.
>
> We will never ask for your password or for a code that signs you in. We ask
> for one code only, after you ask us to add an email, and only in this chat.
> Never give a code to anyone who contacts you first.

**2. Confirmed**

> Thank you, we have confirmed your account. <The next step from step 2. After
> step 3, add: "The new email can confirm it's you from <date, 7 days after the
> save>.">

**3. Could not confirm**

> Thank you for your patience. We could not confirm the account from the
> details we have, so we cannot make this change. Your account and your
> balance are safe. If you can share more details about a recent order, reply
> here and we will check again.
