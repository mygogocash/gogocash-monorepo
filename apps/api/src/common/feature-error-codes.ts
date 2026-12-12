/**
 * #4558: app-authored, stable error codes outside the sign-in flows that a
 * client (the app or the admin) branches on. The global error filter passes
 * only allowlisted codes to the client, so each one must be listed here.
 */
export const FEATURE_ERROR_CODES = [
  // Affiliate click-out (apps/app/src/api/affiliateDeeplink.ts).
  'MINT_IDENTITY_INVALID',
  'OFFER_NOT_ACTIVE',
  'OFFER_NOT_AVAILABLE',
  'OFFER_MANUAL_NO_PROVIDER',
  'AFFILIATE_DESTINATION_UNVERIFIED',
  'INVOLVE_MINT_QUOTA_RATIONED',
  // GoGoTrack kill switch (apps/app/src/gototrack/useGoGoTrackSettings.ts).
  'GOTOTRACK_DISABLED',
  // Withdraw replay refused as settled (apps/app/src/withdraw/staleWithdrawCommand.ts).
  'IDEMPOTENCY_KEY_ALREADY_SETTLED',
  // IN_FLIGHT answers a durable media write (brand, offer, policy, quest)
  // whose same request is still running, and an admin invite to an email that
  // another send is still writing (admin-invite.service.ts): the admin error
  // kit reads "still running", keeps its request key and checks first
  // (apps/admin/src/redesign/ui/errorCases.ts, #5710). The GoGoSpend import
  // and bank link that also used it, and BANK_LINK_UNAVAILABLE with them,
  // were removed (#6834 step 2).
  'IN_FLIGHT',
  // A request key sent again with another payload: a durable media write
  // (policy-media-write.service.ts, quest-media-write.service.ts) or a member
  // merge's mergeId (member-merge-write.ts). The admin error kit reads it as
  // the admin's own earlier try, not someone else's change (#5710).
  'REQUEST_KEY_REUSED',
  // A durable media write's replay whose write committed but whose record
  // could not be read back (policy-media-write.service.ts): the admin error
  // kit keeps the request key, so a retry never saves it twice (#5710).
  'REQUEST_ALREADY_SAVED',
  // Money operations' replay (admin-money-operations.service.ts):
  // OPERATION_IN_PROGRESS when this request id, or another admin's run on the
  // same record, is still running, and OPERATION_FAILED_EARLIER when this id's
  // run stopped or failed. The admin error kit keeps the request key while it
  // runs, so the operation never runs twice, and reads a failed earlier run as
  // the admin's own try, not someone else's change (#5710). The refresh and
  // Held pages still match the words (refreshModel.ts).
  'OPERATION_IN_PROGRESS',
  'OPERATION_FAILED_EARLIER',
  // A manual daily points run (GET /point/save-points, GET
  // /tasks/update-points/:id) that meets another run in progress (#6403,
  // src/point/daily-points-run-fence.ts, behind DAILY_POINTS_FENCE_ENABLED):
  // 409, nothing was run. The caller tries again once that run has finished.
  'DAILY_POINTS_RUN_IN_PROGRESS',
  // Policy category retire and delete content (apps/admin/src/components/policy/PolicyTable.tsx).
  'POLICY_CATEGORY_REVISION_CONFLICT',
  // Quest referral task rules (apps/admin/src/components/quest/QuestTable.tsx).
  'QUEST_REFERRAL_CAP_REQUIRED',
  'QUEST_REFERRAL_TASK_DUPLICATE',
  // Quest task config (QuestTable.tsx save mapper).
  'QUEST_TASK_CONFIG_FROZEN',
  'QUEST_CONFIG_REVISION_CONFLICT',
  // Reward grant actor check (apps/admin/src/redesign/rewards/RewardsPage.tsx).
  'ADMIN_ACTOR_PRECONDITION_FAILED',
  // An admin account save (PATCH /admin/:id) made from an older read: the
  // role or the countries the page sent as expected are no longer stored, so
  // nothing was saved (#5705, src/admin/admin-expected-role.ts). A client
  // reads the admin again and shows the message as written.
  'ADMIN_ROLE_CHANGED',
  'ADMIN_SCOPE_CHANGED',
  // Stale stock save on page 69 (adminV2SettingsInboxStoreApi.ts, #4369).
  'CATALOG_PRODUCT_CHANGED',
  // Stale referral programme save (#5263, point/referral-programme.service.ts):
  // the admin keeps the form and says to reload. Only the code and message pass.
  'REFERRAL_PROGRAMME_CHANGED',
  // Withdrawal whose own MyCashback void stamp is set (#810), refused on the
  // ask, the member's correction, approve and paid (withdraw-dual-payout.ts, #4809).
  'WITHDRAW_MCB_ROW_VOIDED',
  // Manual MiniPay payout to a wallet other than the sign-in wallet (#4661,
  // manual-payout-wallet.ts): refused while step-up is off, a proof needed
  // while it is on, and mark-paid waits out the cool-down.
  'PAYOUT_WALLET_NOT_SIGN_IN_WALLET',
  'PAYOUT_WALLET_PROOF_REQUIRED',
  'PAYOUT_WALLET_COOLDOWN',
  // Admin credits refused on a frozen wallet (Create Reward, Add extra
  // cashback, Give points now), a closed account (Give points now, #5124;
  // Create Reward, #3504 S0; Add extra cashback, #5376) or a disabled account
  // (Give points now, #5325; Add extra cashback, #5376)
  // (src/admin/wallets/frozen-wallet-refusal.ts).
  'MEMBER_WALLET_FROZEN',
  'MEMBER_ACCOUNT_CLOSED',
  'MEMBER_ACCOUNT_DISABLED',
  // An admin credit to the acting admin's own member account (#5862 R-M1,
  // src/admin/two-person-approval.ts): every admin credit refuses it.
  'ADMIN_SELF_CREDIT_REFUSED',
  // A money write to an account merged into another one: the per-member
  // lock's 409 (#4336, src/user/merged-account-lock.ts).
  'MEMBER_ACCOUNT_MERGED',
  // A member merge that would move MyCashback links, asked by an admin who is
  // not head office (#4336, founder 6 Nov 2026; member-merge-write.ts).
  'MEMBER_MERGE_MYCASHBACK_HQ_ONLY',
  // A replay of a finished member merge whose accounts are no longer both in
  // the admin's markets: the merge went through, so the merge page keeps its
  // mergeId instead of reading "nothing moved" (#4336, review L1 on #5671;
  // member-merge-write.ts).
  'MEMBER_MERGE_REPLAY_OUT_OF_SCOPE',
  // Admin save that raises a member rate above the partner limit (#4939,
  // member-rate-refusal.ts): FormOffer and the v2 Cashback section show the
  // message, which carries the numbers.
  'MEMBER_RATE_ABOVE_PARTNER',
  // A positive upsize Max cap saved with no currency (#4365, review round 5,
  // src/admin/admin.service.ts): only a page loaded before both upsize saves
  // sent the currency sends one. The admin shows the message, which says to
  // reload the page and save again.
  'UPSIZE_MAX_CAP_CURRENCY_REQUIRED',
  // #5438 slice 3: the program page's accept named a partner currency the
  // program no longer holds (a sync cleared or changed it since the page
  // read it). Nothing was saved; the admin shows the message, which says
  // to reload the program (src/admin/offer-partner-currency-accept.ts).
  'PARTNER_CURRENCY_NOT_HELD',
  // A reward above 10,000.00 THB or 300.00 USD on Create Reward (#3504 S0,
  // src/admin/rewards/reward-cap.ts).
  'REWARD_OVER_CAP',
  // The v2 reward list switched off, and a list row that pays later while
  // later payouts are not built (#3504 S1, src/admin/rewards/reward-list.service.ts).
  'REWARD_BATCH_DISABLED',
  'REWARD_SCHEDULE_DISABLED',
  // Give later and approve routes while the Give later switch is off (#4970 S2,
  // src/point/admin-point-grant-schedule.guard.ts).
  'POINT_GRANT_SCHEDULE_DISABLED',
  // Cancelling a later payout that already paid, or that is no longer
  // scheduled (cancelled, not given or failed) (#3504 S2b,
  // src/admin/rewards/scheduled-reward-cancel.service.ts).
  'REWARD_ALREADY_PAID',
  'REWARD_NOT_SCHEDULED',
  // Releasing a refused reward key (#5484,
  // src/admin/rewards/reward-key-release.service.ts): a blank reason, a key
  // the server never refused, a key already released, the admin who asked
  // for the reward, and a key that holds a reward (paid or a later payout);
  // and a grant of a released key, or of a key recorded as refused for
  // another member (src/admin/rewards/reward-key-release.ts).
  'REWARD_KEY_RELEASE_REASON_REQUIRED',
  'REWARD_KEY_NEVER_REFUSED',
  'REWARD_KEY_ALREADY_RELEASED',
  'REWARD_KEY_RELEASE_BY_ASKER',
  'REWARD_KEY_PAID',
  'REWARD_KEY_RELEASED',
  'REWARD_KEY_HELD_FOR_ANOTHER_MEMBER',
  // Anyone but head office (a region lead or a country team) saving a setting
  // that applies to every country (#5301, #5326,
  // src/admin/scope/global-setting-write.ts): the referral offer card, a paid
  // product's access mode and the credit-score set-up; since #5366 also a
  // region lead changing the Fee structure's referral bonus or creating the
  // fee record (a country team is refused the whole Fee structure first).
  // The admin shows the message as written; the words can name a more
  // precise reason (a fee record with no referral bonus yet), so a client
  // branches on the code, never the words.
  'GLOBAL_SETTING_COUNTRY_SCOPED',
  // Transactional emails' 30-day counts (#5723 slice 2.3,
  // src/notification-campaign/admin-email-counts.service.ts): 403 for anyone
  // but head office, since the counts cover every country, and 503 until the
  // count index is built (`migrate:email-count-index`), which trying again
  // does not change. The admin shows the message as written, with no Try
  // again on either.
  'EMAIL_COUNTS_COUNTRY_SCOPED',
  'EMAIL_COUNTS_INDEX_NOT_READY',
  // Invite-code journey search (#5359,
  // src/admin/referrals/referrals.service.ts): 503 until the converted-visit
  // index is built (`migrate:referral-visit-converted-index`), so the search
  // is refused instead of scanning every visit for the code. Each search
  // checks again, so trying again works as soon as the index exists. The
  // admin shows the message as written.
  'INVITE_CODE_JOURNEYS_INDEX_NOT_READY',
  // A product access grant add or remove for a member outside the admin's
  // countries, or a member id nobody holds: one 404 for both, so it does not
  // reveal the member (#5342, src/product-access/product-access.service.ts).
  // The admin shows the message as written.
  'USER_NOT_FOUND',
  // A membership tier delete refused because RevenueCat maps the tier, even
  // with no member on it (#4367 OD1, src/admin/membership/membership.service.ts):
  // the Membership page explains it and offers no "Turn tier off".
  'MEMBERSHIP_TIER_REVENUECAT_MAPPED',
  // Create brand's one join with Undo (#5486 slice C,
  // src/admin/brand-grouping/brand-join.codes.ts): the page branches on the
  // refusal (picks, a link already held, a switched-off brand, a lost race,
  // a reused request id) and shows the message as written.
  'BRAND_JOIN_DIFFERENT_BRANDS',
  'BRAND_JOIN_CAMPAIGN_NOT_FOUND',
  'BRAND_JOIN_LINK_HELD',
  'BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN',
  'BRAND_JOIN_COUNTRY_LEFT_OUT',
  'BRAND_JOIN_BRAND_NOT_FOUND',
  'BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM',
  'BRAND_JOIN_BRAND_SWITCHED_OFF',
  'BRAND_JOIN_CHANGED',
  'BRAND_JOIN_REQUEST_REUSED',
  // A retry of a join that went through, now outside the admin's markets
  // (#4336): the join ran, so Create brand must not say it did not finish.
  // The message names nothing outside the markets.
  'BRAND_JOIN_REPLAY_OUT_OF_SCOPE',
  'BRAND_JOIN_NOT_FOUND',
  'BRAND_JOIN_UNDO_CHANGED',
  // A brand grouping Undo that would put a link back into its old brand
  // while the same Involve campaign's other row is in another brand (#5549,
  // src/admin/brand-grouping/brand-grouping.service.ts). The message names
  // both rows and brands by id and the two ways out.
  'GROUPING_UNDO_SPLITS_CAMPAIGN',
  // Approving an "Extra cashback" request whose user_id and aff_sub1 name
  // different members, which would credit both (#5559,
  // src/admin/wallets/wallets.service.ts). The admin shows the message.
  'CASHBACK_REQUEST_OWNER_CONFLICT',
  // Transactional emails' preview (#5723 slice 2.2,
  // src/notification-campaign/admin-email-preview.service.ts): an unknown
  // message key (404), and a language or format the preview does not render
  // (400). The admin shows the message as written.
  'EMAIL_TEMPLATE_NOT_FOUND',
  'EMAIL_PREVIEW_LOCALE_INVALID',
  'EMAIL_PREVIEW_FORMAT_INVALID',
  // A PDPA data export whose email may have been delivered (#5722, founder
  // decision 7 Nov 2026; src/pdpa/pdpa-export.service.ts): the failed request
  // (503) and a request within the next 24 hours (429). The app says to check
  // the inbox, in the member's language (apps/app/src/pdpa/api.ts).
  'PDPA_EXPORT_EMAIL_UNCONFIRMED',
  // Attach member on a held order nobody claimed, asked by anyone but a
  // Super Admin (#5862 R-L2,
  // src/admin/money-operations/admin-money-operations.service.ts): the
  // Unclaimed panel shows the message as written, with no Try again.
  'CLAIM_ATTACH_NO_CLAIM_SUPER_ADMIN',
  // A compensation marked not for an order while the reward record switch is
  // off (#4179, src/admin/rewards/compensation-order.ts): nothing was written,
  // so Give a reward releases its request key and says the kind is off.
  'COMPENSATION_NOT_FOR_ORDER_OFF',
  // Send to Super Admin (#5710 E7, src/problem-report/problem-report.service.ts):
  // the report is over the size cap (413), the API found personal data in it
  // again (422), no address is set (503), 50 went out in the last 24 hours
  // (429), and the email did not go out (503: certainly not sent, or may have
  // been delivered). The admin shows the message as written, with a Ref, and
  // Copy for AI stays available.
  'PROBLEM_REPORT_TOO_LARGE',
  'PROBLEM_REPORT_NOT_REDACTED',
  'PROBLEM_REPORT_NOT_CONFIGURED',
  'PROBLEM_REPORT_DAILY_LIMIT',
  'PROBLEM_REPORT_SEND_FAILED',
  'PROBLEM_REPORT_SEND_UNCONFIRMED',
  // Cloudflare Access web SSO exchange when the Google / Passkey identity
  // passed edge Access but has no row in user_admins (strict whitelist), and
  // self-service request submission when already whitelisted.
  'ADMIN_ACCESS_NOT_WHITELISTED',
  'ADMIN_ACCESS_ALREADY_WHITELISTED',
  // An admin MCP session asked for a money, access or outreach route
  // (src/admin/jwt-auth-admin.guard.ts, admin-mcp-route-catalog.ts): the MCP
  // tool shows the message and says to use the admin web app.
  'ADMIN_MCP_SENSITIVE_ACTION_CLOSED',
  // Admin MCP money, access and outreach actions
  // (src/admin/payout-mcp-gate/admin-mcp-sensitive-gate.ts): the action's
  // switch is off, the API is production, the person's approval is missing,
  // used or does not match, or the amount is over the action's limit. The MCP
  // tool shows the message as written.
  'ADMIN_MCP_ACTION_OFF',
  'ADMIN_MCP_ACTION_PRODUCTION',
  'ADMIN_MCP_ACTION_UNAPPROVED',
  'ADMIN_MCP_ACTION_OVER_LIMIT',
] as const;
