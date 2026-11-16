# Store review rejected a Play badge, a cookie notice, and a late ATT ask

- Lesson: App Review rejected the store build because the server-driven app-open popup carried a Google Play badge, the PDPA analytics notice read as a cookie prompt and the guide loaded Google Analytics with a cookie toast, and iPad never showed ATT because it was asked only on tapping Watch now.
- Why: The build sent to review still carried the previous version's notes. `--auto-submit` exits 1 unless the submission is Finished even when the upload succeeded, so the build log is the proof, and while the version is rejected the resubmit control does nothing until Update Review is used on the version page.
- Source: #5116
