# Run uncontracted port method mutants against caller job specs

- Lesson: When a port contract omits a method, run that method's mutants against the specs of the jobs that call it too, and document inside the contract where that method's fail-closed proof lives.
- Why: In the `#6650` review, a fence that swallowed a store error passed all 76 scheduler-lock tests and died only in three `#6358` takeover specs in other folders.
- Source: #6650, #6358
