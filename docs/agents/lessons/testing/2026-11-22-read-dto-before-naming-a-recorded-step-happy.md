# Read agent DTOs before naming a recorded step a happy path

- Lesson: Before listing a recorded step under "happy / found", read the DTO for that route. Step 14 (`AgentMatchMerchantDto`) must not send `observedAt`; step 17 (`AgentActivateCashbackDto`) needs numeric `offerId` and `networkMerchantId` and must not send `source`. A 400 whose body names `property X should not exist` means the handler never ran.
- Why: #6890 F1 recorded two agent POST routes as validation failures while the PR body called them successful.
- Source: #6890 fix round 1