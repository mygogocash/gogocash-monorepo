# A service-call recording drops command fields

- Lesson: Re-record both trees and diff them, and probe whole commands. A move that only adds maxTimeMS, a hint, or a sort can replay green.
- Why: recorded-service-call.ts compares with toStrictEqual, so key order is ignored. summarizeMongoCommand drops ordered, writeConcern, hint, collation, arrayFilters, let, maxTimeMS, comment, and find skip, batchSize, singleBatch, and readConcern, plus findAndModify sort and fields. plain() turns a driver Map, including sort, into an empty object.
- Source: #6608
