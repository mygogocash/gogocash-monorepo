# Use python3 os.openpty() for child PTY stdin instead of BSD script

- Lesson: To give a child process a real PTY as fd 0 from the agent shell harness, use `python3 -I` with `os.openpty()` and `subprocess.Popen(..., stdin=slave)` instead of BSD `script -q /dev/null`.
- Why: Because the tool stdin is a socket, BSD `script` fails with `tcgetattr/ioctl: Operation not supported on socket` and prints nothing.
- Source: #6808 (6808-e8ca377)
