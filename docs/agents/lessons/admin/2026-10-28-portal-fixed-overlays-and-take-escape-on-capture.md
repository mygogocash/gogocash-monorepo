# Portal fixed overlays, and take Escape on capture

- Lesson: Portal every position:fixed overlay to document.body, and mount it only on the client. Listen for Escape in the capture phase and call preventDefault, because the detail panel closes on Escape unless the event was already default-prevented.
- Why: PageTransition keeps a finished transform, which traps fixed elements. On 28 Oct a dialog's dim covered only the page column, the dialog sat below the fold, a toast scrolled with the page, and one Escape closed both the dialog and the side panel. Unit tests never saw it, because happy-dom has no layout.
- Source: #4437
