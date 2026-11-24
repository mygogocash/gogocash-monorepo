# Removing a step can remove a decision a later step depends on

- Lesson: Before deleting a step, list every value it hands on and who reads each one. When a reader would then see only the default, decide in the same change what that reader does, and test the whole path with only the files the remaining steps write.
- Why: In #6969 the suite steps were removed because they ran pull request code. The same steps ran the planner, and the planner's answer none was what let a review reach the model. With the steps gone the review job would have read the default skipped and ended every paid review as NO VERDICT (suites not run). A fixed path rule in main's runner now makes that decision.
- Source: #6969 (round 4, the fix for finding M1), 24 Nov 2026
