# Test Next after an address page reset

- Lesson: When a local search or filter resets the address page, press Next after the reset lands. Assert both the address and the rows on page 2.
- Why: In Coupons, removing the filter-key update left the list on page 1 even after Next wrote `page=2`. The reset and address assertions still passed.
- Source: #7173
