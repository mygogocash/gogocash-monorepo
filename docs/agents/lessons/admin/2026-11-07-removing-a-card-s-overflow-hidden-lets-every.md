# Removing a card's `overflow-hidden` lets every unbreakable string inside it out: wrap each text leaf

- Lesson: When a card stops clipping (a fixed height becomes a floor), give every text leaf inside it `[overflow-wrap:anywhere]`: values, asides, sub lines and timeline titles, not only the value. Pin it with the longest real string (a 39-character IPv6, a long URL or email), not the mock's short sample.
- Why: #5797 dropped `h-[340px] overflow-hidden` from the member hub's list cards. The Login row's sign-in IP aside had no wrap, so an IPv6 address ran 107px past the card at 390 and 59px under the next card at 1280. The mock only had `2001:db8::1`, so the overlap probe and the width harness never saw it.
- Source: #5797 (card #5707, review round 2 M1)
