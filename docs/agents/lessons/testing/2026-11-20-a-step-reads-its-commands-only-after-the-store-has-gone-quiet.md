# A step's commands are read after the store has gone quiet, not when the answer arrives

- Lesson: When one of several reads started together fails, the answer comes back at once while a sibling read goes on to its `populate` reads, so whether those commands had been sent when the effects were read is a race. Read a step's command log only after no command is in flight and none has started or ended for a short while (25 ms here), and a step that leaves work running records it every time.
- Why: The membership list's count-failure step recorded the sibling's two `populate` finds in one run and not in the next. A second re-record from empty folders showed 70 differing lines in that one file while the replay of the first recording stayed green, so only a re-record into nothing, compared with the committed files, shows it. The kit's `commandLog` now counts the commands started and finished and waits for quiet before it reads.
- Source: #6402 Part 20
