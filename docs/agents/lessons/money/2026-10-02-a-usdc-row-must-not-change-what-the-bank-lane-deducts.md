# A USDC row must not change what the bank lane deducts

- Lesson: A solana_usdc withdraw row must store THB as its currency and as the deducted amount, with USDC only in solana_amount_atomic. Do not reuse withdraw_mode 'manual': a unique index allows only one pending manual row.
- Why: On 2 Oct 2026 checkWithdraw deducted only rows matching the literal mycashback_id: [], summed per row currency from amount_total. A row that stored USDC in that currency would let the bank lane withdraw the same funds again.
- Source: #2974
