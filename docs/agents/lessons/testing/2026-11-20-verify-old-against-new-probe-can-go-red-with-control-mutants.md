# Prove a builder's old-against-new probe can go red using control mutants

- Lesson: Before trusting an old-against-new probe, copy it and `main`'s service (`git show origin/main:<service> > zz-old-service.scratch.ts`) into a `cp -c -R` scratch tree, run it under `test:mongo`, and verify control mutants (filter change, gained guard, narrowed `$in`, order swap, skipped call) turn it red.
- Why: A probe that has only ever passed proves nothing; on #6815, 6 of 6 control mutants made the probe fail, with the skipped call failing the command-count check before writing any diff.
- Source: #6815 (6815-6f34642-firstpass)
