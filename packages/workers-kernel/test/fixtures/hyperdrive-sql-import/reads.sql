-- Test data for test/hyperdrive-sql.spec.ts: a Text module that a Worker imports. The lint reads it whole.
SELECT 1;
SET search_path = app;
SELECT pg_advisory_lock(1);
