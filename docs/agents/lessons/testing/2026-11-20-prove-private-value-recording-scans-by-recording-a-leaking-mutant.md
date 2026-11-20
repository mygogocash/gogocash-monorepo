# Prove private-value recording scans by re-recording a leaking mutant into empty folders

- Lesson: A private-value scan reading recordings from disk guards record time only; prove it works by recording with a leaking mutant into emptied folders (`RECORD_RESPONSES=1`) and expecting only the scan test to fail.
- Why: On #6823, replaying a leaking mutant fails the step comparison instead, whereas recording steps 30 and 80 into emptied folders failed only the two scan tests.
- Source: #6823 (6823-02cfda8)
