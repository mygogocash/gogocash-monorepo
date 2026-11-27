# Pin an in-transaction read with a row committed outside after its first read

- Lesson: For each read a service makes inside a transaction, add a contract case that reads in the transaction, commits a matching row outside it, reads again in the transaction and expects the first answer both times, then reads outside to show the row matches the filter. On an in-memory fake, commit only the collections the transaction wrote.
- Why: On #6929 seven in-transaction reads could drop their session with no test failing, PR A's command log included (M27, M28, S1 to S5). The fake committed a transaction by replacing every table it had touched, so a read-only transaction erased the row committed outside it, and the first run of these cases failed on the fake for that reason alone.
- Source: #6929 (fix round 1, M1)
