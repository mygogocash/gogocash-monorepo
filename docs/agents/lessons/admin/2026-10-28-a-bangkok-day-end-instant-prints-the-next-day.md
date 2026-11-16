# A Bangkok day-end instant prints as the next day

- Lesson: nextBangkokDayStart always returns a T17:00:00.000Z instant, which is 00:00 on the following Bangkok day. When a screen shows that instant as a last day, format the instant minus 1 ms, and test the real T17:00:00.000Z value under TZ=Asia/Bangkok.
- Why: The member notice uses the day of expiresAt minus 1 ms, but admin date helpers format in the viewer's zone, so "Expired on" printed 15/10 for a member told 14/10. Midday fixtures never cross that boundary, a UTC CI run passes the wrong code and the right code alike, and all 42 panel tests stayed green with and without the 1 ms fix.
- Source: #4425
