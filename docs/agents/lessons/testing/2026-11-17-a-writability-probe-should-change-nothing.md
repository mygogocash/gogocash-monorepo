# A writability probe should change nothing

- Lesson: To prove a database member accepts writes during a cutover, use a write that changes nothing, such as a deleteOne of a random id. It gives the same answers as an insert, and leaves no data on production.
- Why: In #6603, an insert probe left a document on the target at every release and abort.
- Source: #6603
