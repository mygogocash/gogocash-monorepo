# A two-at-once step asserts only the outcome every order keeps

- Lesson: Two claims of the same key can finish in more than one order. The loser reads the winner's row as it stands at that moment, so `deliveryState` is `pending` or `sent` depending on whether the winner's mark has landed, and a sort of the two responses flips. Record only what every order keeps: both answers are 201, the duplicate flags are one `false` and one `true`, both name the same claim key, one row is stored, and the provider was called once at most. Run that assertion many times in one process. Do not pin the command list, the activity metadata, or the loser's delivery state.
- Why: The send-and-claim race recording matched one interleaving. Official runs failed 2 of 20, and a hot loop failed 17 to 37 percent, while the one-winner outcome never failed.
- Source: #6894
