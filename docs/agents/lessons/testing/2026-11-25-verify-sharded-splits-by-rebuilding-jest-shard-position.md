# Verify sharded test splits by rebuilding Jest's sha1 _shardPosition independently

- Lesson: Verify a sharded test split independently by rebuilding Jest's own shard function (`sha1` of the `rootDir`-relative path fed into `_shardPosition`) outside the PR's code over a `git`-listed spec set and comparing against the shard report artifacts.
- Why: Recomputing Jest's shard assignment independently confirms split correctness without relying on the PR's own splitter implementation.
- Source: #6994 (`notes/reviews/6994-a885155.md`)
