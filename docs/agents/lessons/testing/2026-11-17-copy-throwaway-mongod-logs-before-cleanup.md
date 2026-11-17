# Copy a throwaway mongod's log out before cleanup removes its data folder

- Lesson: Copy a throwaway `mongod`'s log file to a safe location before experiment cleanup removes its data directory.
- Why: In `#6603` round 3, the first E6 run deleted its temporary data folder before anyone read the log of the `SIGABRT` that turned out to be the finding.
- Source: #6603 round 3
