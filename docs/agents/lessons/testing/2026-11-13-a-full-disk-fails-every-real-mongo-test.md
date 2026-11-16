# A full disk fails every real-Mongo test

- Lesson: Before a batch of `npm run test:mongo`, check free space, and treat a log that says the disk is under MongoDB's minimum as an invalid run, not a killed mutant.
- Why: On 13 Nov 2026 the data volume fell to about 438 MB free and every real-Mongo test failed with MongoDB 8.3.7's 500 MiB floor (`524288000` bytes). Minutes later the space was back, and a mutant harness had counted those red runs as kills.
- Source: #5440
