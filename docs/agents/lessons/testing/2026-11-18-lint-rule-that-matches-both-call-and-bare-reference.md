# A lint rule that matches both a call and a bare reference needs a fixture for the aliased form

- Lesson: A lint rule that matches both a call and a bare reference needs a fixture for the aliased form.
- Why: #6696 M15 dropped the bare-name branch and all 134 lint tests stayed green while an aliased postgresClientOf passed in a Mongo adapter.
- Source: #6696 ([6696-3349fea])
