# Every FX source checks quotes against one shared per-currency band

- Lesson: Every FX source that screens a quote (fallback exchangerate-api.com and the quest Frankfurter/ECB provider) calls `fallbackFxRateBand` itself, never a copied band table. A currency whose fallback rates stay refused for 6 hours raises one `ops.fx.fallback_rate_refused` alert per episode (per currency), not one per table or per pair.
- Why: A copied band drifts from the fallback screen, so quest FX can accept a rate the fallback would refuse (or the reverse). One slipped currency fails every banded table that points at it; alerting per table floods ops for a single episode.
- Source: #5907 (R7, R8)
