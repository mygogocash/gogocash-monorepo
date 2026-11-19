# Slice moved code blocks on Prettier column-0 closing lines with unique anchors

- Lesson: When comparing moved code mechanically against `main`, split each block at Prettier column-0 closing line, key blocks by a unique anchor, and print one status per block.
- Why: A brace-depth slicer mis-cut template literals into ten false `DIFFERENT` blocks, and a non-unique start line compared the wrong function.
- Source: #6804 (6804-ef1ec6c-firstpass)
