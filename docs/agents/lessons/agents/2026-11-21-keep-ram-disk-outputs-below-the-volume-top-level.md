# Keep RAM-disk outputs below the volume's top level

- Lesson: Write a sweep's output folders under a subfolder of the RAM disk (`/Volumes/<disk>/runs/<name>`), never at its top level: the Bash tool's removal check refuses `rm -rf /Volumes/<disk>/<name>` as a top-level folder of a mounted drive, so a stale top-level folder can only wait for the disk to be detached, and a rerun needs a new name.
- Why: the first mutant control of #6404 Part 1b wrote `/Volumes/gg6404p1b/mut-ctrl`; clearing it for a rerun was refused, and the runs moved to `/Volumes/gg6404p1b/runs/`.
- Source: #6404 (Part 1b)
