-- Value-free, snapshot-consistent backup manifest (issue #3023, slice S2).
--
-- The caller owns the transaction. The producer (pg-r2-backup.sh) opens
--   BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY
--   SET TRANSACTION SNAPSHOT '<the snapshot pg_dump used>'
-- so the manifest describes exactly the rows in the dump. The verifier
-- (pg-restore-verify.sh) opens its own REPEATABLE READ READ ONLY transaction on
-- the restored copy. Both run
--   psql -X -q -A -t -v ON_ERROR_STOP=1 ... -f manifest.sql
-- so this file holds no BEGIN or COMMIT.
--
-- Output, one JSON object per line, LF endings, no spaces:
--   [
--   {"kind":"meta",...},
--   {"kind":"table",...}       one per ordinary table, by schema then table
--   {"kind":"sequence",...}    one per sequence, sorted the same way
--   ]
-- Every object line except the last ends with ','. Names sort with the "C"
-- collation so both sides order them the same whatever the database locale.
--
-- No column value ever leaves the database. A table line carries the row count
-- and two order-independent aggregates of a 64-bit hash of each row's text:
-- sum (numeric, so it cannot overflow) and bit_xor. A sequence line carries its
-- ownership and covers_max: whether the sequence would hand out a value above
-- every value already in its owning column. last_value itself is never
-- emitted. Sequence state is not transactional, and pg_dump reads it after the
-- snapshot, so the value differs between producer and restore by design; the
-- property that matters after a restore (no duplicate key on the next insert)
-- is what covers_max records.
--
-- Every line must match the allowlist in pg-r2-backup.sh and
-- pg-restore-verify.sh. The JSON is assembled with format() and
-- to_json(name)::text, because json_build_object inserts spaces.

-- pg_dump zeroes its own server-side timeouts; this session does the same, so a
-- role or database default cannot cancel the single long statement below or
-- end the transaction that holds the snapshot (transaction_timeout needs
-- PostgreSQL 18, the supported floor). The producer bounds the session from
-- the client instead. lock_timeout stays bounded, as pg_dump's
-- --lock-wait-timeout, so a lock queued behind DDL fails the run rather than
-- waiting forever.
SET LOCAL statement_timeout = 0;
SET LOCAL transaction_timeout = 0;
SET LOCAL lock_timeout = '300s';

-- Pin every setting that changes a value's text form, so the producer and the
-- restored copy hash identical text. row_security = off makes a table with an
-- active row-level security policy fail loudly (as pg_dump does) instead of
-- being counted short. search_path = pg_catalog means no user schema can
-- shadow a function or operator used below.
SET LOCAL TimeZone = 'UTC';
SET LOCAL DateStyle = 'ISO, YMD';
SET LOCAL IntervalStyle = 'postgres';
SET LOCAL extra_float_digits = 3;
SET LOCAL bytea_output = 'hex';
SET LOCAL lc_monetary = 'C';
SET LOCAL search_path = 'pg_catalog';
SET LOCAL row_security = off;

-- The catalog query below returns exactly one row: the text of one SELECT that
-- \gexec then runs. That SELECT is a UNION ALL of
--   g = 0   '['
--   g = 1   the meta object
--   g = 2   one aggregate per ordinary table (relkind 'r', which includes
--           partition leaves and unlogged tables), read FROM ONLY so a parent
--           in a classic inheritance tree is not counted twice
--   g = 3   one object per sequence
--   g = 9   ']'
-- ordered by (g, ord). A window over the same order appends the separating
-- comma to every object line that is followed by another object line.
--
-- System schemas, TOAST and temporary schemas, temporary relations and
-- extension members (pg_depend deptype 'e') are excluded: pg_restore recreates
-- extension objects from the extension script, not from the dump's data.
--
-- The whole-row reference is written (r.*)::text rather than r::text, because
-- an unqualified r would resolve to a column if the table had one named r.
-- Each table is scanned once; nothing aggregates row text, so memory stays
-- bounded by one row at a time.
WITH rel AS (
  SELECT
    c.oid,
    c.relkind,
    n.nspname::text AS nsp,
    c.relname::text AS rel,
    row_number() OVER (
      PARTITION BY c.relkind
      ORDER BY n.nspname::text COLLATE "C", c.relname::text COLLATE "C"
    ) AS ord
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'S')
    AND c.relpersistence IN ('p', 'u')
    AND n.nspname NOT IN ('pg_catalog', 'information_schema')
    AND left(n.nspname::text, 8) NOT IN ('pg_toast', 'pg_temp_')
    AND NOT EXISTS (
      SELECT 1
      FROM pg_depend AS e
      WHERE e.classid = 'pg_class'::regclass
        AND e.objid = c.oid
        AND e.deptype = 'e'
    )
),
tbl AS (
  SELECT format(
    'SELECT 2, %s::bigint, format(%L, %L, %L, count(*), coalesce(sum(s.h), 0), coalesce(bit_xor(s.h), 0)) FROM (SELECT hashtextextended((r.*)::text, 0) AS h FROM ONLY %I.%I AS r) AS s',
    rel.ord,
    '{"kind":"table","schema":%s,"table":%s,"rows":%s,"sum":"%s","xor":"%s"}',
    to_json(rel.nsp)::text,
    to_json(rel.rel)::text,
    rel.nsp,
    rel.rel
  ) AS part, rel.ord
  FROM rel
  WHERE rel.relkind = 'r'
),
seq AS (
  -- Ownership comes from the automatic ('a', serial or OWNED BY) or internal
  -- ('i', identity column) dependency on a table column. PostgreSQL requires
  -- an owning table in the sequence's own schema, so owned_by_table is the
  -- bare table name. covers_max is
  -- computed only for ascending sequences that own an integer column; it is
  -- null otherwise. The owning table is read without ONLY so a partitioned
  -- parent includes every partition. max() over an empty column is null,
  -- which counts as covered.
  SELECT format(
    'SELECT 3, %s::bigint, format(%L, %L, %L, %L, %L, %s)',
    rel.ord,
    '{"kind":"sequence","schema":%s,"sequence":%s,"owned_by_table":%s,"owned_by_column":%s,"covers_max":%s}',
    to_json(rel.nsp)::text,
    to_json(rel.rel)::text,
    coalesce(to_json(t.relname::text)::text, 'null'),
    coalesce(to_json(a.attname::text)::text, 'null'),
    CASE
      WHEN o.refobjid IS NOT NULL
        AND s.seqincrement > 0
        AND a.atttypid IN ('int2'::regtype, 'int4'::regtype, 'int8'::regtype)
      THEN format(
        '(SELECT CASE WHEN m.mx IS NULL THEN %L WHEN q.is_called THEN (q.last_value >= m.mx)::text ELSE (q.last_value > m.mx)::text END FROM (SELECT last_value, is_called FROM %I.%I) AS q, (SELECT max(%I) AS mx FROM %I.%I) AS m)',
        'true',
        rel.nsp,
        rel.rel,
        a.attname,
        tn.nspname,
        t.relname
      )
      ELSE quote_literal('null')
    END
  ) AS part, rel.ord
  FROM rel
  JOIN pg_sequence AS s ON s.seqrelid = rel.oid
  LEFT JOIN pg_depend AS o
    ON o.classid = 'pg_class'::regclass
    AND o.objid = rel.oid
    AND o.refclassid = 'pg_class'::regclass
    AND o.refobjsubid > 0
    AND o.deptype IN ('a', 'i')
  LEFT JOIN pg_class AS t ON t.oid = o.refobjid
  LEFT JOIN pg_namespace AS tn ON tn.oid = t.relnamespace
  LEFT JOIN pg_attribute AS a
    ON a.attrelid = o.refobjid
    AND a.attnum = o.refobjsubid
  WHERE rel.relkind = 'S'
)
SELECT format(
$sql$SELECT x.line || CASE WHEN x.g BETWEEN 1 AND 3 AND lead(x.g) OVER (ORDER BY x.g, x.ord) < 9 THEN ',' ELSE '' END
FROM (
SELECT 0 AS g, 0::bigint AS ord, '['::text AS line
UNION ALL %s%s%s
UNION ALL SELECT 9, 0::bigint, ']'::text
) AS x
ORDER BY x.g, x.ord$sql$,
  format(
    'SELECT 1, 0::bigint, format(%L, current_setting(%L)::integer, to_json(pg_encoding_to_char(d.encoding)::text)::text, to_json(d.datlocprovider::text)::text, to_json(d.datcollate::text)::text, to_json(d.datctype::text)::text, coalesce(to_json(d.datlocale::text)::text, %L)) FROM pg_database AS d WHERE d.datname = current_database()',
    '{"kind":"meta","format":"pg-backup-manifest/v1","server_version_num":%s,"encoding":%s,"locale_provider":%s,"datcollate":%s,"datctype":%s,"datlocale":%s}',
    'server_version_num',
    'null'
  ),
  coalesce((SELECT string_agg(E'\nUNION ALL ' || tbl.part, '' ORDER BY tbl.ord) FROM tbl), ''),
  coalesce((SELECT string_agg(E'\nUNION ALL ' || seq.part, '' ORDER BY seq.ord) FROM seq), '')
)
\gexec
