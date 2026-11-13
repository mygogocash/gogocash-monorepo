# An icon pick list names every place the icon shows, not only its menu line

- Lesson: Before asking the owner to pick a replacement for an admin icon, grep every use of that `FrameIcon` name (`name=`, `icon=`, `icon:` in `src/redesign`, `src/components`, `src/lib`) and list all of them beside the pick. When one name serves several meanings, split it into new names first, so a pick changes only the places it was picked for.
- Why: The 13 Nov 2026 pick list showed only menu lines, so the owner picked a dollar sign for Cash flow without seeing that the same `swap` icon also drew Member merge and Member referrals, and a gear for Settings while `sliders` also drew every Filters button. The build had to split those names and keep the old picture's closest match elsewhere.
- Source: admin icon picks, 13 Nov 2026 (this PR)
