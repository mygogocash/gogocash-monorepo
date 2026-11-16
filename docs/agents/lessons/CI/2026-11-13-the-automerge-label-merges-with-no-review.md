# The automerge label merges a PR once the CI gate passes

- Lesson: If a PR still carries the `automerge` label, stop and report. A main move made that way still means stop and report until it is cleared. The founder's own words did not drop the fresh review for agent merges.
- Why: The workflow "Automerge / Merge labeled PRs when checks pass" squash-merges any labelled PR once `CI / CI gate` passes. On 13 Nov it merged #6300 (39 files), #6301 (16 app files) and #6309 with no review; #6316 (74 files, founder-locked withdraw and referral-offer paths) carried the label; the workflow refused it, and it was merged by hand at 23:35 ICT on 13 Nov with no review. Three of five reviewed automerge PRs (#6300, #6301, #6316) had a Medium that CI passed, and one reached members. On 14 Nov the founder stopped putting the label on his own PRs.
- Source: #6300
