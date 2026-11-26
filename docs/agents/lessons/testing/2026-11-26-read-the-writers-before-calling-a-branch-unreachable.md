# Read the writers before calling a branch unreachable

- Lesson: A branch that cannot be reached inside one transaction can still be reached through a stored state that other code leaves behind. Read the writers of the fields it checks before recording it as dead. `updateQuestTasks` in `point.service.ts` treats a missing `config_revision` as revision 0, and bumps `config_revision` on a frozen quest for a wording edit; those two states reach the award path's frozen-quest return, its freeze re-read and its "config fence did not converge" throw.
- Why: On #6901 those lines of `adoptQuestRevision` had no recorded step. Steps 47 and 48 record them from those states, and a mutant on each changes the answer.
- Source: #6901
