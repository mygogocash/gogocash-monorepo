# Read the Images log when PR CI Trivy is still green

- Lesson: The image gate warms a fresh Trivy database on every preview push, while PR CI's trivy-fs uses a day-keyed cache, so a new HIGH advisory can fail the promote while PR CI stays green. Read the Images job log, fix with a range-keyed override plus a floor test plus OVERRIDE_EXPLAINED, and prove it on the next promote.
- Why: On the 20 Nov 15:17 promote (#6839 and #6840) a new HIGH failed the image gate with PR CI still green.
- Source: #6839 and #6840 (Trivy cache), 21 Nov 2026
