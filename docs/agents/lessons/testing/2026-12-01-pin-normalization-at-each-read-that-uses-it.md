# Pin normalization at each read that uses it

- Lesson: When sibling reads share a normalized argument, exercise a value that normalizes differently from its input and check the behavior of each consumer.
- Why: On #7333, the open-claim read was pinned, but passing the raw order number to the conversion read still passed the suite. A full-width order number exposes the missed tracked-order refusal.
- Source: #7333
