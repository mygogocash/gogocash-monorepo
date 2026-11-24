# Capture credential text before cleanup deletes it

- Lesson: Read the identity token file and walk the federation cache into the secret list before cleanup runs, and scan the verdict, the summary, the comment, the suite log, the patch and the stat.
- Why: emit used to open the token file after cleanup had removed the folder, so a verdict that quoted the token was posted. The tests a token printed from the deleted credential folder is redacted and a federation cache secret printed in a finding is redacted fail if the read moves after cleanup.
- Source: #6969
