# Allow-list the one event that may restore a cache

- Lesson: Guard every cache restore with the one event that may restore, `github.event_name == 'pull_request'`, never with a deny-list such as `github.event_name != 'push'`. Pin it with a sweep that requires that conjunct on each restore, in its own `if:` or its job's, whatever the workflow's triggers are.
- Why: The deny-list from #6768's follow-up kept pushes clean, but schedules, manual runs and `depot ci run` trials (event `api`) still unpacked entries a pull request can plant, in lanes holding the PostHog apply key, `EXPO_TOKEN` and `DEPOT_TOKEN`. A planted Trivy DB could also turn a scheduled DevSecOps verdict green. Any trigger added later would have restored too.
- Source: #7011 item 5 (#7017 first pass F1 and F2, 25 Nov 2026)
