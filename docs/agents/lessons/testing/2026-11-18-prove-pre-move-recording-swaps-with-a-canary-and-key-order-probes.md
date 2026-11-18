# Prove a pre-move service swap on recordings with a failing canary edit and an A/B proxy probe

- Lesson: When proving committed recordings against `main`'s pre-move service (by placing `git show <base>:<service>` beside the head's, handing it the model or shims, and swapping only the provider or `build()`/`take()` in a scratch spec), add a positive-control canary edit in `main`'s copy that must fail steps so you know the swap took effect, and run an A/B probe that preserves key order, `Map` sorts, and `$in` id kinds.
- Why: An unedited swap that passes 24/24 cannot prove the swap ran (`#6777`, whereas a one-line log canary failed 20 of 95 steps on `#6780`), and the recorded harness sorts keys and turns a `Map` sort into `{}` (`#6660`), while `#6759`'s A/B proxy found the one non-hex `_id` input where `main` and head differed.
- Source: #6660 ([6660-5b2f424]), #6759 ([6759-bc44f12]), #6777 ([6777-6ef6a1f-firstpass]), #6780 ([6780-057fb82])
