# Pin filter and pipeline key order with JSON.stringify checks and empty-folder re-records

- Lesson: Because `recorded-response.ts` compares parsed JSON with `toStrictEqual` (ignoring key order on filters and pipelines; only `find` sorts are ordered pairs), pin moved query key order in an adapter or stub-model spec with `JSON.stringify` equality (proved with a key-swap mutant) and re-record on `main` and head into empty folders.
- Why: On #6818, a reordered compare-and-set filter (`R-KEY`) failed only the adapter JSON pin; on #6828, the PR text claimed recordings preserved key order byte-for-byte.
- Source: #6818 (6818-06ae61f), #6828 (6828-ea54168-firstpass)
