# Treat a lane ending its turn without a status file as stopped

- Lesson: When an agent lane ends its turn saying it is waiting for completion while no status file exists, treat it as stopped: check the status file, heavy slots and running processes, then send it back instructing it to run checks in the foreground and never end a turn while a command runs.
- Why: In #6403 Part 5 recordings half b, a Gemini T3 lane ended its turn saying it was waiting for completion while nothing was running and no status file had been written, and the task appeared completed.
- Source: #6403 (coordinator inbox)
