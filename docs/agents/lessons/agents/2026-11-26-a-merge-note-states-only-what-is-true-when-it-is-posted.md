# A merge note states only what is true when it is posted

- Lesson: Check every "now" sentence in a merge note against the tool code before you launch the merge. The note may state only what is already true.
- Why: #6982's note said the pipeline's readers now read the shards, while `bin/stage1-pace` and `bin/packs_lib.py` still read the rows file, so the merger refused to sign it.
- Source: #6982 (`notes/lessons-inbox.md`)
