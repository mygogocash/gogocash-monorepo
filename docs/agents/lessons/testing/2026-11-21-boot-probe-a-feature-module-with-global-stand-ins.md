# Boot-probe a feature module with stand-ins for @Global modules

- Lesson: Boot-probe one feature module on a real replica set with `MongooseModule.forRoot` plus the module, stand in the app's `@Global()` modules it leans on (as `data-access/transaction-store.testing.ts` does), and prove the probe with a dropped-provider control.
- Why: On #6856 a bare `RatingModule` boot failed on `TermsAcceptanceGuard`'s `LegalDocumentService`. With the stand-in it passed, and with the provider dropped it failed naming `CreditScoresPort` at index [7].
- Source: #6856 (module boot), 21 Nov 2026
