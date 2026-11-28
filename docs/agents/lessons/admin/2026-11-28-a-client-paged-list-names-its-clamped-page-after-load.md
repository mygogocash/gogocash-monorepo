# A client-paged list names its clamped page in the address only after the list loads

- Lesson: when a redesign list pages its rows in the browser and clamps the page (for example `paginateQuestList`), write the clamped page back to the address only when the read has succeeded. Before the read, the empty list clamps every page to 1, so the correction drops a deep link's page.
- Why: a link to page 9 of a list that has 3 pages shows page 3, but the address still said page 9. Back and a copied link then named a page that the admin did not see. A correction with no load guard sent `/quest?page=2` to `/quest` while the list loaded.
- Source: #5707 S13 (Quest list)
