# Count locked paths from the full risk-tier output

- Lesson: Count founder-locked paths from the full `scripts/risk-tier.mjs` output before you quote the number. A recorder that keeps only the first 40 lines drops paths once the marker lines and the path list pass that cap.
- Why: #6982 had 37 locked paths. `founder-lock-chunked` piped through `head -40` would have recorded 32 of them, because three chunks add marker lines. The cap was widened to 400.
- Source: #6982 (`notes/lessons-inbox.md`)
