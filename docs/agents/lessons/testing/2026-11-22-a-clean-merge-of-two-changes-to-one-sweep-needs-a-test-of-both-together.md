# A clean merge of two changes to one sweep needs a test of both together

- Lesson: When main and a PR both change the same sweep, git can merge them with no conflict in the code and every test from both sides can still pass, while no test runs one side's rule inside the other side's new branch. After such a merge, add the cross case: drive the PR's new branch with main's rule both met and broken, then run a mutant that drops main's rule only inside that branch and check that it fails a named test.
- Why: In the #6912 merge round, `UserService.runAccountErasures` held main's non-optional GoGoSpend purge (#6834 step 2) and the PR's soft-skip of the Firebase login removal. A mutant that skipped the purge only on the soft-skip path failed 2 of 187 tests, and both were the two cross tests added in that round; all 185 tests from the two sides passed it.
- Source: #6912 (merge of main after #6934)
