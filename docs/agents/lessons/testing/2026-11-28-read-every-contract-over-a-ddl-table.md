# A DDL slice reads every contract over the table, including the writers

- Lesson: Before choosing a column type, read every contract that stores the collection, the writer ports included, for an explicit null beside a missing field, `__v`, undeclared keys, a string in a number path, and store order. The reader port named in the plan is not the only one.
- Why: #7225 read the public CMS contract and missed the admin banner and curated-list contracts, which store `image_1: null`, `__v`, `legacy_note`, an undeclared `target`, and `position: 'x'`.
- Source: #7225
