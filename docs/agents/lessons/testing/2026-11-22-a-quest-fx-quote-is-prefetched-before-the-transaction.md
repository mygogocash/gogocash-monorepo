# A quest FX quote is prefetched before the transaction

- Lesson: A spend award reads the THB quote from the `QuestEventFxQuotes` passed into `applyOutboxInSession`. That object is filled by `prefetchOutboxFx` before the transaction. A quote stub on the service is not asked again inside the transaction.
- Why: A recorded USD spend step left the in-transaction provider returning a rate, and the award still threw `No immutable THB FX quote is available for USD` because the call passed no prefetched quotes.
- Source: #6901
