# Pin filter and pipeline key order with JSON.stringify checks

- Lesson: Because `recorded-response.ts` compares parsed JSON with `toStrictEqual` (ignoring key order on filters and pipelines; only `find` sorts are ordered pairs), pin moved query key order in an adapter or stub-model spec with a `JSON.stringify` equality check and prove it with a key-swap mutant.
- Why: On #6818, a reordered compare-and-set filter (`R-KEY`) failed only the adapter JSON pin; on #6828, a PR text said the recordings keep "pipelines and filters with their key order" and replay "byte for byte".
- Source: #6818 (6818-06ae61f), #6828 (6828-ea54168-firstpass). See also [prove-moved-commands-byte-identical-with-key-order-and-maxtimems](./2026-11-17-prove-moved-commands-byte-identical-with-key-order-and-maxtimems.md).
