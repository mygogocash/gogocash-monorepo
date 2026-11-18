# A mutant that reads a row through a call the fake model lacks (`findOne` on a fake that has `find` only) dies by TypeError and proves nothing about what it was meant to test

- Lesson: A mutant that reads a row through a call the fake model lacks (`findOne` on a fake that has `find` only) dies by TypeError and proves nothing about what it was meant to test; read through the call the fake has, and print the failing test titles of the one test that must catch it.
- Why: My first seven #6753 never-logged mutants (L1 to L7) all died that way.
- Source: #6753 ([6753-c01e018])
