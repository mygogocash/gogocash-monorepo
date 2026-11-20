# Test your proposed new step against a surviving mutant before reporting it

- Lesson: Before reporting a surviving mutant, record the step you plan to ask for on unmutated code and run the survivor against it; if it still passes, inspect input construction to see if the mutant is equivalent.
- Why: On #6812, swapping `live` and `rate` in `sort=live_rate` looked unpinned until checking showed `customer_rate` is null for every non-live row, making the swap equivalent.
- Source: #6812 (6812-eeab13f-r2)
