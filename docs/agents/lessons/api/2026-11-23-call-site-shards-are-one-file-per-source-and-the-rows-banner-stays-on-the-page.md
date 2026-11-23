# Call-site shards are one file per source, and the rows banner stays on the page

- Lesson: `npm run audit:call-sites` writes `docs/migration/call-sites/<path under apps/api/src>.json` only. One folder feeds both the call-site spec and the stage-1 module totals, which are the sum of those shards in memory. The rows jsonl, the pages and the totals JSON are `--totals` only. Do not put a staleness banner inside a `*.rows.jsonl` or `*.totals.json` line: `parseRows` and the pipeline readers JSON-parse every non-empty line. The banner belongs on the markdown page.
- Why: A shared module row made two Parts in the same module merge into a count that was wrong by one. A comment line in the jsonl would fail those parsers the same way a hand edit does.
- Source: item 5 stage 2 (stacked on the transaction-shard stage). The serializers are `callSiteShards` and `moduleRowsFromShards`.
