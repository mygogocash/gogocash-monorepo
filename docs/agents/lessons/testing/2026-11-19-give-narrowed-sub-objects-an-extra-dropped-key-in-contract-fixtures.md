# Give every narrowed sub-object in an exact-row contract fixture an extra dropped key

- Lesson: Seed at least one stored key that the port must omit inside every narrowed sub-object of an exact-row contract fixture.
- Why: A fixture containing only the kept keys cannot fail an adapter that spreads the whole sub-object, letting `R5` on `rating` in `#6804` pass both stores while `D15` on `block` died.
- Source: #6804 (6804-ef1ec6c)
