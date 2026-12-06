# Give a port's match key and its new row different values in at least one contract case

- Lesson: When a port method takes both a key that picks the row to replace and the new row itself (here `CommerceCartPort.putLine(cartId, key, line)`), have at least one contract case where the key and the new row disagree, taken from a real caller path. In the cart, the service keeps `dto.variant_sku` as the key, but an inactive variant falls back to `product.default_sku` in the line. Cases that pass the same value for both cannot tell "match by the key" from "match by the new row".
- Why: On #6464 Part K6 every putLine case passed the same SKU as the key and in the line. The mutant that matched the old line by `line.variant_sku` passed on both contract legs, the route recordings and the race spec. The case "drops the line of the given key when the new line carries another SKU" kills it on both legs.
- Source: #6464 Part K6 (mutant C6)
