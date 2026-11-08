# A fixed set of cards gets fixed columns, never auto-fit, once the page can be wide

- Lesson: When a page fills the window (`PageContainer width="wide"`), give a known number of cards (8 scorecards, 4 number frames, 3 or 4 info cards) columns that divide it (`@min-[960px]:grid-cols-4`), and pin the rows with `gridRowsAt` from `src/redesign/testing/gridColumns.ts` at several rooms (960, 1069, 1309, 1549px), not the class text. Keep auto-fit for lists whose length comes from data.
- Why: `repeat(auto-fit,minmax(200px,1fr))` follows the room, so the Executive overview's 8 cards broke 5 + 3, 6 + 2 and 7 + 1 at 1440 to 1920px, each narrower than in the old 1040px page, and the test that pinned the class string pinned the defect (#5788 review round 1, M1).
- Source: card #5707 (S14, review round 1 M1 on #5788)
