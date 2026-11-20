# Never hardcode a date in a reusable watch script

- Lesson: Take the date from `date -u` or a script argument instead of hardcoding a calendar date in a reusable watch script.
- Why: `promote-proof.sh` hardcoded `2026-11-19` in two places, leaving the watchdog bot's promote guard blind on 20 Nov until fixed.
- Source: #6831 (coordinator notes, 20 Nov 2026)
