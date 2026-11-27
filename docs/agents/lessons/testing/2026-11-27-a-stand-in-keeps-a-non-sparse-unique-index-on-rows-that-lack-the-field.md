# A stand-in keeps a non-sparse unique index on rows that lack the field

- Lesson: A unique index that is not sparse indexes a missing field as null, so MongoDB refuses a second row without that field (`E11000 ... dup key: { email: null }`). A stand-in has to refuse it as well, both for rows the harness stores and for its own creates. If it does not, a contract that stores two such rows passes on the stand-in and fails on the replica set, and no one can tell which store is wrong.
- Why: The admin accounts contract stored two admins without an email, for the labels read's missing-field rows. The in-memory stand-in accepted both, and only the MongoDB leg refused them. The contract now stores one row without an email and one without a username, and the stand-in refuses a second row without an email.
- Source: #7108
