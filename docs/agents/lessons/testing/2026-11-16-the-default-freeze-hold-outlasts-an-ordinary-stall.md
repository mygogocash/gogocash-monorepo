# The default freeze hold outlasts an ordinary stall

- Lesson: The freeze runner's default hold is the longest it allows (3600s). A stalled, killed or disconnected runner must not let writes return after about a minute. Mark the member stepped down before `replSetStepDown` is sent, and treat a lost reply (`MongoNetworkTimeoutError`) as a network error so a later exit still releases.
- Why: A 60s lease lapses during a 70s stop, and the runner prints nothing until it is resumed. A step-down whose reply is lost used to exit without a release, leaving the member read-only for the whole hold.
- Source: #6603
