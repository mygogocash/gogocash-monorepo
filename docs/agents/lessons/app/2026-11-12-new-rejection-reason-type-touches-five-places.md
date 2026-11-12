# A new rejection reason type lands in five places at once, and member words never name a fraud check

- Lesson: Adding a `ConversionRejectionReasonType` means the API list and its note rules (`conversion-rejection-reason.ts`), the contracts copy (`packages/contracts`, guarded by the parity spec), the API take-back words (`partner-reversal-line.ts`), the admin label map (`rejectionReasonsApi.ts`, plus the admin mock and redesign page tests that pin the list), and the app maps (`walletTransactions.ts` shared English and `walletBrandWords.ts` brand words, en/th/vi). Member copy for a shop's fraud check states only the shop's decision ("{brand} decided this order is outside its cashback terms"); it never says fraud, unusual or flagged.
- Why: Each map is a `Record` over the type, so a missed one is a type error or a silent fallback; and naming a fraud check reads to the member as an accusation (owner, #5455).
- Source: #5455
