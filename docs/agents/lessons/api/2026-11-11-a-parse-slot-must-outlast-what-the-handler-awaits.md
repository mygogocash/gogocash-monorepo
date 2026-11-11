# A parse slot held until the answer must outlast what the handler awaits

- Lesson: A body-parse slot that is held until the response ends, with a timer that destroys the socket, needs a limit longer than the slowest thing the handler awaits. Pin it in a spec against that budget (for example `EMAIL_ATTACHMENT_SEND_BUDGET_MS`), not against the parse.
- Why: The problem-report send reused the merge's 60 s slot limit while its email with an attachment may take 120 s. A slow provider would cut the admin off while the email could still go out, and sending again would email the Super Admin twice.
- Source: #6098 (review finding IR-3)
