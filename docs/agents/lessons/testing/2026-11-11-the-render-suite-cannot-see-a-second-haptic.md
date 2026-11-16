# The render suite cannot see a second haptic

- Lesson: No assertion in the render suite could see a second haptic, so 4124 green tests proved nothing about double fire.
- Why: `react-native-web` Pressable stops click propagation, so a bubble listener on document never fires. With the kit default on there were 21 same-tick clicks in 6 groups, and after the fixes the only real one left was the founder-locked withdraw guide confirm (a press plus `commit`).
- Source: #6058
