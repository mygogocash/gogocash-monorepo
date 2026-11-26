# One agent turn is not one model request

- Lesson: Before a worst case is stated, count the model requests of one review on the real CLI: a cut answer, a refusal, a broken stream. Bound the review as the budget plus one more request, set the budget to the worst case of the first request, and size the input so that the sum is inside the cap.
- Why: With `maxTurns: 1` the pinned CLI still sent up to four full requests when answers were cut, and one more after a refusal. The gate held the worst case of one request (3.84 USD) while a review could reach about 7.80 USD against a cap of 5.00.
- Source: the CI reviewer v2 build, the successor of #6969: review round 1 of 25 Nov 2026 (Mythos on 3e5aaa4470), finding M2 and decision 4
