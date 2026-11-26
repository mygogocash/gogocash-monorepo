# Ask every input of a review by commit SHA

- Lesson: Take the file list and its patches from the comparison of the two commits (`compare/{base}...{head}` with both SHAs), not from the list of the pull request. Walk the trees from the commit that same answer names.
- Why: A list asked by pull request number is the diff against whatever base branch the pull request has at that moment. A base switched while the list was read gave another diff with the same paths, the same head blobs and numbers that add up, and every check passed: the model was shown a planted line as unchanged context.
- Source: the CI reviewer v2 build, the successor of #6969: review round 1 of 25 Nov 2026 (Mythos on 3e5aaa4470), finding M1
