-- Referral claim backfill, dry run (#9098, epic #9079, 12 Dec 2026).
--
-- Read only: one SELECT. It prints one row of counts and two times, never a
-- member id. Run it before apply.sql, and again after it: the second run must
-- show rows_to_add = 0. README.md in this folder has the whole procedure.
--
-- What is missing. From the move to PostgreSQL on 10 Dec 2026 until #9111
-- reached production, a friend who answered "Who invited you?" had their
-- inviter credited (users.referred_by), but the PostgreSQL adapter wrote no
-- approved claim row. Each of those credits left two rows, which this query
-- pairs:
--   1. The answer: a referralcodeentries row from the question (source
--      post_signup, referral_page or named_after) whose code named the inviter.
--   2. The credit's receipt: the join points row the credit queued in
--      quest_outbox, keyed account:<friend>:attribution_repaired:v1. It names
--      the same inviter and was stamped within a minute after the answer, by
--      the same request. Its occurred_at is the credit's instant, the value
--      #9111's adapter writes as decided_at.
-- A pair is added only while the friend's inviter is still that inviter and
-- the friend has no approved claim row of any kind.
--
-- Columns:
--   rows_to_add               rows apply.sql would add, one per friend
--   friends, inviters         distinct members those rows name
--   first_credit_utc,
--   last_credit_utc           the earliest and latest decided_at among them
--   already_recorded          pairs whose friend already has an approved row
--                             (credits made once #9111 was live): left as is
--   skipped_inviter_changed   pairs whose friend now has another inviter, or
--                             no account: not added
--   answers_without_receipt   friends whose answer names their current inviter
--                             but has no receipt and no approved row: not added.
--                             A friend invited at sign-up who later typed the
--                             same code lands here; that answer was refused.
--
-- Keep the credits CTE word for word the same as the one in apply.sql.
WITH answers AS (
  SELECT e.user_id, e.resolved_inviter_id, e.created_at
  FROM public.referralcodeentries e
  WHERE e.source IN ('post_signup', 'referral_page', 'named_after')
    AND e.resolved_inviter_id IS NOT NULL
    AND e.created_at >= timestamptz '2026-12-10 00:00:00+07'
),
credits AS (
  SELECT DISTINCT
         o.aggregate_id AS claimant_id,
         o.payload ->> 'referrer_id' AS inviter_id,
         o.occurred_at AS decided_at
  FROM answers a
  JOIN public.quest_outbox o
    ON o.source_type = 'account_registration'
   AND o.source_event_id = 'account:' || a.user_id || ':attribution_repaired:v1'
  WHERE o.event_type = 'attribution_repaired'
    AND o.aggregate_id = a.user_id
    AND o.payload ->> 'referrer_id' = a.resolved_inviter_id
    AND o.occurred_at >= a.created_at
    AND o.occurred_at < a.created_at + interval '1 minute'
),
classified AS (
  SELECT c.claimant_id,
         c.inviter_id,
         c.decided_at,
         EXISTS (
           SELECT 1
           FROM public.referralclaims rc
           WHERE rc.claimant_id = c.claimant_id
             AND rc.status = 'approved'
         ) AS recorded,
         EXISTS (
           SELECT 1
           FROM public.users u
           WHERE u.id = c.claimant_id
             AND u.referred_by = c.inviter_id
         ) AS stands
  FROM credits c
),
unreceipted AS (
  SELECT DISTINCT a.user_id
  FROM answers a
  JOIN public.users u
    ON u.id = a.user_id
   AND u.referred_by = a.resolved_inviter_id
  WHERE NOT EXISTS (
          SELECT 1 FROM credits c WHERE c.claimant_id = a.user_id
        )
    AND NOT EXISTS (
          SELECT 1
          FROM public.referralclaims rc
          WHERE rc.claimant_id = a.user_id
            AND rc.status = 'approved'
        )
)
SELECT
  count(*) FILTER (WHERE stands AND NOT recorded) AS rows_to_add,
  count(DISTINCT claimant_id) FILTER (WHERE stands AND NOT recorded) AS friends,
  count(DISTINCT inviter_id) FILTER (WHERE stands AND NOT recorded) AS inviters,
  to_char(
    (min(decided_at) FILTER (WHERE stands AND NOT recorded)) AT TIME ZONE 'UTC',
    'YYYY-MM-DD"T"HH24:MI:SS"Z"'
  ) AS first_credit_utc,
  to_char(
    (max(decided_at) FILTER (WHERE stands AND NOT recorded)) AT TIME ZONE 'UTC',
    'YYYY-MM-DD"T"HH24:MI:SS"Z"'
  ) AS last_credit_utc,
  count(*) FILTER (WHERE recorded) AS already_recorded,
  count(*) FILTER (WHERE NOT stands AND NOT recorded) AS skipped_inviter_changed,
  (SELECT count(*) FROM unreceipted) AS answers_without_receipt
FROM classified;
