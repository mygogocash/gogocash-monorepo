# A simulator Release build is not a device proof

- Lesson: A local iOS simulator Release build does not meet a proof that asks for a preview build or a device. Record that half as pending when no phone is available. The preview profile is an internal distribution, which is a device build.
- Why: On 9 Nov 2026 the review of #5955 caught the recorded simulator run after the store build was already cut.
- Source: #5955
