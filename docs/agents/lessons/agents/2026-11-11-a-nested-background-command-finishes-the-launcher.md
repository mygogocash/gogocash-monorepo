# A nested background command finishes the launcher

- Lesson: A nested `cmd &` inside a background shell call finishes the launcher at once, so the real command is no longer the job you are waiting on.
- Why: Run the real command as the background job and wait on its log marker.
- Source: #5169
