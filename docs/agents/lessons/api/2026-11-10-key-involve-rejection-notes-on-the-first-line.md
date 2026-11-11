# Key Involve rejection notes on the first line only

- Lesson: Key affiliate partner rejection notes on the first line before `\r\n` or `\n` in `partnerNoteKey`. Do not include subsequent lines in the note key.
- Why: Involve appends the purchased product title on subsequent lines after `<reason>\r\n<product>`. Keeping the full text makes every note key unique to the specific item, which breaks team note overrides and leaves repeated occurrences unmapped on the team list.
- Source: #5455
