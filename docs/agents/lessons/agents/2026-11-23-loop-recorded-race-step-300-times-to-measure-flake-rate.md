# Loop a recorded race step 300 times in a scratch copy to measure its flake rate

- Lesson: Measure a recorded race step by looping its body 300 times inside one Jest test in a scratch copy and counting distinct outcomes against the recording.
- Why: Five one-shot replays of #6894's race step all passed while a 300-iteration loop exposed a 10% to 17% flake rate.
- Source: #6894 (6894-9240450.md), 23 Nov 2026
