# The support inbox cannot import a module that reaches WithdrawModule

- Lesson: Do not import a module that imports WithdrawModule into SupportInboxModule. Put the dependency the other way: the new module (here SupportAiModule) imports what it needs and sits in AppModule beside SupportInboxModule.
- Why: WithdrawModule imports UserModule, and UserModule imports SupportInboxModule, so SupportInboxModule → X → WithdrawModule is a module cycle that fails bootstrap without forwardRef.
- Source: feat/support-ai-member-lookups (stage 3 inbox AI)
