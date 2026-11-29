# A bare findOne reads the oldest stored row

- Lesson: Before a DDL slice states how a bare findOne() picks among several rows, grep every reader contract for a seed that stores a lower id after a higher one. MongoDB answers natural insertion order, so the table needs a write-order identity column that an adapter never writes, and the read is ORDER BY that column. The copy from MongoDB inserts rows in that same order.
- Why: The fee_rates table first used the lowest id. admin-offer-review stores fee(1), then fee(0), then fee(2), and expects fee(1). The lowest id is fee(0). A later update of the singleton does not preserve ctid, so the order has to be an identity column.
- Source: #7212
