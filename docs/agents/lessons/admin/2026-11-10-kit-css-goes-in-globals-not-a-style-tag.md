# Kit CSS goes in globals.css, not in a rendered style tag

- Lesson: Put keyframes and classes for admin kit components in `apps/admin/src/app/globals.css` (between named markers if a test reads them), never in a `<style>` element rendered by a component.
- Why: A rendered style tag's CSS is part of the page's text. In tests happy-dom does not hoist it, so the contrast walker read the keyframes as copy, and the member Messages page's "no address shown" check failed on the `@` of `@keyframes`. A screen reader would also speak it inside a live region. M4 first rendered the CSS this way, and the admin coverage run on push caught it.
- Source: #5709 (M4)
