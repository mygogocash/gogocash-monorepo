# Build period-boundary fixtures after setting the step clock

- Lesson: Set the recorded step's clock before building its fixtures. Derive timestamps meant to fall inside or outside a period from the same boundary and time zone the request uses.
- Why: A membership timestamp built at suite definition used the wall-clock month, while the request compared it with the frozen month's start. The fixture crossed the cutoff when the wall clock rolled into December.
- Source: #7613
