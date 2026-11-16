# An edited-files run misses specs that pin old behaviour

- Lesson: A run of only the edited files misses specs elsewhere that still pin the old behaviour.
- Why: One auth spec still pinned `provider: minipay`, and only the full `apps/api` run, about 12 minutes, found it.
- Source: #5169
