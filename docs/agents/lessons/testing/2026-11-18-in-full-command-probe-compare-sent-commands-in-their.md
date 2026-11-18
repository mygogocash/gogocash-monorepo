# In a full-command probe

- Lesson: In a full-command probe, compare sent commands in their sent key order, but compare replies and stored rows with sorted keys, and label dates by millisecond value: MongoDB 8.3.7 orders the fields of an upsert-created document differently on each run of the same command, and the service's new Date() and Mongoose's updatedAt land in the same millisecond only sometimes.
- Why: #6706: six runs of main's registry service gave six distinct raw traces and varying date labels from identical commands.
- Source: #6706 ([6706-923303d])
