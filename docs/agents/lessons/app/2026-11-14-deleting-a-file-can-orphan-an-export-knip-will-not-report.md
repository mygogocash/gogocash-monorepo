# Deleting a file in apps/app/src can orphan an export that knip will not report

- Lesson: After deleting a file, run `git grep -n -w <name>` for each export it imported from a file that stays, and list every one left with no importer in the PR body or in the next Part's Plan. A green `npm exec -- knip --no-progress` does not answer this.
- Why: `knip.json` lists `src/**/*.{ts,tsx}` as entries for `apps/app`, so knip never reports an unused file or export there. Deleting `screens/home/BottomNavIcon.tsx` left `bottomNavIcons` in `screens/home/homeAssets.ts` with no importer, and knip stayed green.
- Source: #3351 (Part 1, 14 Nov 2026)
