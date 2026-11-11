# A stored partner payload drops fields that grant a privilege

- Lesson: Before persisting a partner's raw body, drop fields that themselves grant a privilege or skip a check (`raw.hold_kept_*` here) on every non-internal ingest lane (`storeConversion`), not only the one postback you are changing.
- Why: A postback or pull can otherwise plant a fake "kept" record and change how the conversion is treated.
- Source: #5886 (W-1)
