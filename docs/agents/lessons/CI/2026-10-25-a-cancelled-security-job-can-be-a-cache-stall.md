# A cancelled security job can be an Actions cache stall

- Lesson: When the DevSecOps aggregate says "saw: cancelled", read the cancelled sibling before touching scanners. Retry the cancelled job and the aggregate together.
- Why: On #4079 every scanner passed and `devsecops-gate` still went red: `security job results: success success success success cancelled`. The cancelled job was `provenance / lane commits` (timeout 5 minutes). `actions/setup-node` turned on npm caching because package.json has `packageManager`, and the cache lookup hit `Request timeout` on GetCacheEntryDownloadURL. `hidden-code` has the same 5-minute timeout. A durable `package-manager-cache: false` on both setup-node steps was offered on 25 Oct and was not done yet.
- Source: #4079
