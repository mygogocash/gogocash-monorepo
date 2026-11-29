# A failed claim is retried only on the channel it was claimed for

- Lesson: When a send plans its route again on every attempt (a reroute that depends on a switch or a time window), compare the newly planned channel with the one stored on a failed claim before reclaiming it, and refuse the retry with a 409 when they differ. Compare channels, not delivery kinds, so an ordinary retry on the same channel still goes out.
- Why: On #7149, a late Messenger reply whose LINE push failed went out in-app on the retry once in-app chat was switched on. If the push had in fact landed, the member got the reply twice, because the LINE retry key fences LINE retries only, and the record still named LINE.
- Source: #7149 (review `7149-3e69dcd`, L1)
