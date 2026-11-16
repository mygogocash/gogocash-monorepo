# A locked token list still matches a useFactory

- Lesson: When a founder-locked spec lists Nest providers by class (`tokenOf` returns `provider.provide ?? provider`), a service that gains a port stays on that list if the script provider is `{ provide: Service, useFactory }` and the factory builds `new Service(new MongoAdapter(model), ...)`. Do not add a new provider token and do not edit the locked spec. The adapter constructor must not call the model: the same spec resolves the service with every model stubbed as `{}`.
- Why: #6396 Part 3. `account-closure-payout-count.spec.ts` is locked and expects `MarketAvailabilityService` in the token list and a successful compile against empty models.
- Source: #6396 (`apps/api/scripts/count-account-closure-payouts.ts`)
