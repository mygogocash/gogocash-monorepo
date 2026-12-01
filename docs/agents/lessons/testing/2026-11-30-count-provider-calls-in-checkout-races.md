# Count provider calls in checkout races

- Lesson: Assert one call to the payment provider and one stored payment attempt when two checkouts contend for the last stock.
- Why: Moving the provider call before the stock hold made both requests reach the provider while only the winner stored a payment attempt.
- Source: #7303
