# Cloudflare bulk delete and security.txt each need a second check

- Lesson: In the DNS table, re-select every row on one page before a bulk delete, then check the authoritative nameservers. Saving the security.txt gear does not enable it: turn the row's Status switch on, and verify with curl that the origin is no longer 404.
- Why: On 26 Oct the selection survived a search change ("2 of 5 selected"), but bulk delete removed only the rows on screen. The security.txt configuration saved while the switch was off, so the origin still answered 404.
- Source: #6655 (this PR), coordinator's notes, 26 Oct
