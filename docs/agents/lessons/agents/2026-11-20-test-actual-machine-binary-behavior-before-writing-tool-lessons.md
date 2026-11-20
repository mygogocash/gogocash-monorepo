# Test what the machine's actual binary does before stating tool behaviour in a lesson

- Lesson: Re-read self-contradictory coordinator notes and run the actual binary on the machine before turning them into a lesson; on this macOS host `/usr/bin/timeout` is Apple's binary (flags `-f -k -p -s -v`, no `--version`), and when its child is SIGSTOPped it exits 1 with the child gone rather than orphaned.
- Why: On #6813 file 3, a coordinator note claimed GNU timeout orphaned a SIGSTOPped child, while testing `/usr/bin/timeout` on the machine showed the Apple binary exited 1 without orphaning.
- Source: #6813 (6813-7c61805, 6813-bebb189-r2). See also [stop-wrapped-background-jobs-from-leaf-child-up](./2026-11-19-stop-wrapped-background-jobs-from-leaf-child-up.md).
