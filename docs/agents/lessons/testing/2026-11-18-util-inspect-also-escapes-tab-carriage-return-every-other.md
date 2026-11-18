# Util.inspect also escapes a tab

- Lesson: Util.inspect also escapes a tab, a carriage return, every other control character (U+0000 to U+001F, U+007F to U+009F) and a lone surrogate inside a nested string, so a helper doc that lists what a nested dump cannot find must name them beside the newline, the backslash and the all-three-quotes case, and the planted phrase must hold none of them.
- Why: #6753's R8 wording (a newline, a backslash, or all three quote kinds) was taken from the first review and still left out a tab: { a: 'col1<TAB>col2' } prints \t.
- Source: #6753 ([6753-ce64683])
