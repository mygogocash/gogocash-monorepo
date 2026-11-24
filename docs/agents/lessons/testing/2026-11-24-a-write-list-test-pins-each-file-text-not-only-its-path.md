# A write-list test pins what each file gets, not only which paths it writes

- Lesson: When a generator's write list moves into a helper, test the text of every entry as well as its path: parse the JSON entry and deep-compare it with the scan, match the banner and the count rows of the page entry, and compare each shard entry with its committed file. Prove it with a mutant that swaps two texts and keeps every path: the test must fail by name (#6979 fix round 2, mutants N11 and N13 to N16).
- Why: The test of `transactionInventoryFilesToWrite` compared paths only, and the only check of the two totals files read the committed copies. Swapping the `--totals` texts, so that `tx-sites.json` got the page and `tx-sites.md` got the JSON, passed all 62 tests (#6979 first pass, mutant N11). The #6667 write-list test checks names only, so it has the same gap.
- Source: #6979
