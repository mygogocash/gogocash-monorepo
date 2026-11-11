# Prove Back by the query it restores

- Lesson: In an admin page test on happy-dom, prove Back with `history.back()` and the previous query (use `history.forward()` when the opened view must come back). Assert `history.length` only when a click should add an entry.
- Why: happy-dom leaves `history.length` unchanged after `history.back()`. A length check stays red when Back restored the query, and stays green when the query never moved.
- Source: #5707
