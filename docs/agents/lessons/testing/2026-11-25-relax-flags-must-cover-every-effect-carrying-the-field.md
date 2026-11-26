# Ensure recorded relax flags cover every effect carrying the relaxed field

- Lesson: Make any recorded step's relax flag cover every effect that carries the relaxed field (including insert commands and watched row effects), not only the HTTP receipt and primary output.
- Why: On `#6902` step 62, relaxing `amount_minor` on the receipt and `awards` output left `quest_outbox` insert commands and `questOutbox` row effects pinning it, silently breaking the claim that a follow-up could land without re-recording.
- Source: #6902 (`notes/reviews/6902-52447b1.md`)
