# Split a latency window at each deploy

- Lesson: Before building a performance fix from a median, list the timed requests and split them at each deploy that could already contain the fix.
- Why: #3930 reported `GET /admin/conversion-all` at a median of 17,749 ms over 16 to 23 Oct 2026. All six slow loads were on 16 Oct. #3549 reached production on 17 Oct, and the 47 loads after it took 41 to 166 ms. The ticket's three named causes were real code and not the cause. It was closed on 23 Oct with an evidence comment and no PR.
- Source: #3930
