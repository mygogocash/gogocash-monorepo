# The test mongod keeps its data in memory

- Lesson: `npm run test:mongo` keeps mongod's data in memory (a private folder in /dev/shm on Linux, a RAM disk on macOS) unless `MONGO_TEST_STORAGE=disk`, so a recorded app boot that runs long, or a mutation sweep that has to cap its runners per mongod, points at DDL on disk before it points at a timer: check where the data lives before raising a timeout or cutting the runners.
- Why: A recorded app boot creates every collection and index of every registered model, one WiredTiger table at a time. On a quiet Mac Studio the median boot of the 100-model offer and involve modules took 3.7 s on disk and 0.23 s in memory, six at once 16.6 s and 1.2 s, twelve at once 38.4 s (the slowest 40.4 s, against the harness's 60 s budget) and 3.4 s; 36 CPU burners left the disk figures where they were.
- Source: #6769 item 8, #6785
