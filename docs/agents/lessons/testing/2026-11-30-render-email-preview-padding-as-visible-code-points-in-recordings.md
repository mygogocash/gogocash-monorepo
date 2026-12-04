# Render email preview padding as visible code points in recordings

- Lesson: Encode non-ASCII characters in the captured email HTML as visible code-point markers before writing a recording. Replay with the same encoding.
- Why: Rendered preview padding can contain long runs of invisible characters. Visible markers preserve the exact sequence without introducing an invisible payload into a fixture.
- Source: #6402 Part 13b, PR A
