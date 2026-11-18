# When a redaction has two layers (a replaced field and a custom inspect label)

- Lesson: When a redaction has two layers (a replaced field and a custom inspect label), mutate each layer alone and assert with util.inspect customInspect:false or on the field itself.
- Why: #6696 M5a removed the config replacement and the leak spec stayed green because the label hid it.
- Source: #6696 ([6696-3349fea])
