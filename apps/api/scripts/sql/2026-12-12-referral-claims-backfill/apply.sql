-- Referral claim backfill, apply (#9098, epic #9079, 12 Dec 2026).
--
-- WRITES. Adds the approved claim rows dry-run.sql counts as rows_to_add, and
-- nothing else: no other table and no existing row changes. README.md in this
-- folder has the whole procedure; run it only on the founder's go.
--
-- Before running, set expected_rows below to rows_to_add from dry-run.sql,
-- run moments before. Left NULL, the statement refuses. If this run finds a
-- different number of rows, it refuses too, and writes nothing: run
-- dry-run.sql again and use its new count.
--
-- One statement, so one transaction: it adds every row or none. A second run
-- adds nothing, because every friend it would add now has an approved row; a
-- concurrent run waits on the advisory lock, then finds nothing and refuses.
--
-- Each row is the one #9111's adapter writes after a credit
-- (recordAutomaticApproval in user-service-aux.postgres.adapter.ts):
--   id           a new ObjectId-shaped key (this run's time, then 16 random
--                hex digits)
--   claimant_id  the friend           inviter_id   the inviter
--   named_by     NULL (the question passes '', written as NULL)
--   evidence     'friend_named'       masked       '' (the question masks
--                                                   nothing: a code is public)
--   status       'approved'           decided_by   'auto'
--   decided_at   the credit's instant: the receipt's occurred_at
--   created_at, updated_at  the write time: now(), the same in every row of
--                one run, so the run's rows can be found again; the closing
--                notice prints it, in UTC to the microsecond
--   version      0
--   referral_code, decided_reason and extra stay NULL, as the adapter leaves
--   them.
DO $backfill$
DECLARE
  expected_rows CONSTANT integer := NULL;
  added integer;
BEGIN
  IF expected_rows IS NULL THEN
    RAISE EXCEPTION
      'expected_rows is not set: set it to rows_to_add from dry-run.sql, run just before';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('gogocash referral claims backfill 9098', 0)
  );

  -- Keep the credits CTE word for word the same as the one in dry-run.sql.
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
  )
  INSERT INTO public.referralclaims
    (id, claimant_id, named_by, evidence, masked, inviter_id, status,
     decided_by, decided_at, created_at, updated_at, version)
  SELECT
    lpad(to_hex(floor(extract(epoch FROM now()))::bigint), 8, '0')
      || substr(md5(gen_random_uuid()::text), 1, 16),
    c.claimant_id,
    NULL,
    'friend_named',
    '',
    c.inviter_id,
    'approved',
    'auto',
    c.decided_at,
    now(),
    now(),
    0
  FROM credits c
  WHERE EXISTS (
          SELECT 1
          FROM public.users u
          WHERE u.id = c.claimant_id
            AND u.referred_by = c.inviter_id
        )
    AND NOT EXISTS (
          SELECT 1
          FROM public.referralclaims rc
          WHERE rc.claimant_id = c.claimant_id
            AND rc.status = 'approved'
        );

  GET DIAGNOSTICS added = ROW_COUNT;
  IF added <> expected_rows THEN
    RAISE EXCEPTION
      'dry-run.sql counted % rows to add, this run found %: nothing was written. Run dry-run.sql again and use its new rows_to_add.',
      expected_rows, added;
  END IF;

  RAISE NOTICE
    'referral claims backfill: added % approved claim rows with created_at %; keep it, an undo needs it (README.md)',
    added,
    to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US"+00"');
END
$backfill$;
