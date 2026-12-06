# An enabled-only wire case compares the options the base wire case does

- Lesson: when a wire test runs a second time with a switch turned on (here the cap upsize date), compare the same command options as the base wire case, through one shared helper that drops only the command name, its body and the driver's metadata, and keep the whole pipeline or filter comparison. A case that keeps only the collection and the pipeline cannot see an option the adapter adds only while the switch is on.
- Why: in #6405 Part 24 the upsize wire case compared the command name and the pipeline text only, so an adapter that sent `allowDiskUse: true` only while `UPSIZE_MAX_CAP_ENFORCE_FROM` was set passed both the base wire case (date unset) and this one.
- Source: #6405 Part 24, PR B, fix round 3 (#7832, `withdraw-read.port.contract.mongo.spec.ts`).
