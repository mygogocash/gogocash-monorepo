# Hiding a field: read the section text that talks about it

- Lesson: When a change hides a field or box, search the same section's title, description and helper lines for words that still describe it ("required", "attach", "upload") and change them in the same PR, behind the same switch. On `/missing-orders` the wide form's "Extra context" description still said screenshots were required after the receipt box was hidden.
- Why: A test that only checks the box is gone passes while the screen still asks the member for something they cannot give.
- Source: #3115 (claim form round 3: desktop note drops the photo line, 13 Nov 2026)
