# A NaN guard before a caught read is invisible on MongoDB

- Lesson: To pin a guard that skips a read for a NaN number, assert that no command was sent, using the fake leg's command log. On real MongoDB, a contract case that compares answers cannot pin it.
- Why: In the claim tap read, removing `Number.isFinite(providerOfferId)` left every MongoDB case green, including one with a stored `offer_id: NaN`. Mongoose refuses to cast NaN for a Number path, so nothing reaches the server. The read's catch then returns the same `undefined`. The fake does not cast, so it recorded the read, and only a command-log case killed the mutant.
- Source: #6398 Part 9a
