# Pass Model.create options as a one-element array

- Lesson: Mongoose 9 `Model.create(doc, options)` with a single document treats `options` as a second document. Pass options as `create([doc], options)`, and run an option-free `create([doc])` control beside an options mutant, because the array form also changes the call's shape.
- Why: On #6857 the option-free control died in the same places as the options mutants M-O0, M-O1, and M-O2.
- Source: #6857 (Model.create options), 21 Nov 2026
