# secondaryPreferred reads the primary on a one-node set

- Lesson: Do not treat readPreference secondaryPreferred as a read of a secondary. On a single-node replica set it falls back to the primary.
- Why: A review of #6328 marked this Low. The Railway Mongo runbook describes single-node replica sets, so that preference does not move the read off the primary.
- Source: #6328
