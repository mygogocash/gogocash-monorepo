# A decoy a findOne should read first must sort first in its index

- Lesson: A `findOne` with no sort answers the first row in the order of the index the planner picks, not the row stored first. A decoy meant to be read when a predicate is dropped must sort first in that index, and the mutant run must show the decoy is read. The quest conversion state's unique index orders the rows of one task and scope by `conversion_identity`.
- Why: On #6901 step 30b's decoy `involve:default:C-other` sorted after `involve:default:C-30b`, so dropping `conversion_identity` from the prior-state read still found the right row and changed only commands. Renamed `C-30a`, the decoy is read and the answer changes.
- Source: #6901
