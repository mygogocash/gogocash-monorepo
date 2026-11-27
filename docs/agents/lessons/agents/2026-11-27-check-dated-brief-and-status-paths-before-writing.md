# List dated brief and status paths before writing and pick a new suffix if present

- Lesson: Before writing a dated brief or status file, `ls` the target path first and pick a fresh suffix (`fixround2-`, `fixround3-`) if it exists, because overwriting reuses the prior file's path and can trip a waiter immediately.
- Why: Overwriting #6891's earlier dated fix-round brief and reusing its status path would have fired the waiter on the older status file.
- Source: #6891 (`notes/lessons-inbox.md`)
