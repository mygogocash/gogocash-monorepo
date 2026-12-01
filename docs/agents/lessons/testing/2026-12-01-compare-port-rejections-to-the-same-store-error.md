# Compare port rejections to the error from the same store call

- Lesson: When a port promises to propagate a store error unchanged, compare the rejection by reference. Supply the original error to the stand-in and capture the real driver's error from the failing call.
- Why: A replacement error kept the numeric MongoDB code and passed the contract while changing the admin guard's outage log. The driver emits the original `find` error in `commandFailed`, so the real-store test can check its type, message and identity.
- Source: #7335
