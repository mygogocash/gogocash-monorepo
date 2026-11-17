# Spot-check large lesson backfills against full source paragraphs

- Lesson: For large lesson backfills, run stratified corpus spot-checks (42+ samples) against the full coordinator state paragraphs rather than relying on title-only grep.
- Why: Single-blob corpus title matches look weak or miss invented facts until you read the matching paragraph in full.
- Source: #6655
