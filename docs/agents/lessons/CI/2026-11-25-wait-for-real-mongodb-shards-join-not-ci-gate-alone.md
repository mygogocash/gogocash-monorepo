# Wait for Real-MongoDB shards Join on recorded specs, not CI gate alone

- Lesson: For any PR touching a recorded MongoDB spec, wait for `Real-MongoDB specs in shards / Join the shards` on the exact head commit rather than treating a green `CI / CI gate` as final.
- Why: `CI / CI gate` can go green before the sharded Real-MongoDB workflow starts; on `#6970` r2, `CI gate` was green at 01:57:24Z while the shard plan only started at 02:01:29Z.
- Source: #6970 (`notes/reviews/6970-21810bb.md`)
