# Scan large JSONL transcripts with python3 -I instead of macOS ugrep bounded regexes

- Lesson: On this Mac, `grep` is `ugrep`, which rejects bounded-context regexes like `.{0,200}X.{0,200}` on large JSONL files with 'exceeds complexity limits'; scan transcripts with `python3 -I` and slice around each match.
- Why: Bounded-context `grep` patterns failed on large JSONL transcripts during #6825 reviews.
- Source: #6825 (6825-e4dc84f), coordinator notes, 20 Nov 2026
