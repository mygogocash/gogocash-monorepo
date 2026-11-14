# A screenshot baseline rendered from a tree behind main is stale the day it merges: merge main first, then render

- Lesson: Render screenshot baselines from a tree that contains current `main`, and open the diff image before naming a cause. A picture rendered from an older tree already shows copy, layout or flags that `main` has changed since, and a lane that runs only nightly reports that as a failure days later.
- Why: In #3358 the phone home baseline (b14f6ce2ea, 11 Nov) showed the heading "ร้านโปรดของฉัน", which #6023 had renamed to "แบรนด์โปรดของฉัน" on 10 Nov, so `VIS-01 home` failed by 946 pixels on every try on 12 and 13 Nov. The plan guessed a late image or an x86_64 render difference. Byte-identical `-actual.png` files on all six tries ruled out varying content, the seven other pictures matching on x86_64 ruled out the architecture, and the diff image showed one heading.
- Source: #3358 (`apps/app/e2e/visual-screens.spec.ts`, `knowledge/testing/index.md`)
