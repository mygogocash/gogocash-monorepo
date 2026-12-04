# Seed stored targets for derived port filters

- Lesson: When a port derives its filter from a first read, seed two listed rows that link to distinct stored targets. Also seed an unlisted row and a listed row with a legacy scalar link, each pointing to its own stored target.
- Why: Both legs of #7284's contract accepted taking only the first member's links, taking unlisted members' links, and accepting a scalar link. The new fixture makes all three changes alter the returned rows.
- Source: #7284 (fix round 1, M1)
