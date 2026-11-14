# The money rule for the database move

**Status:** a draft for the founder's signature (D11 in the Plan on #2137).
No claim that the two databases agree is made before he signs it.

The vectors that put this rule in numbers are in
`packages/contracts/src/money-vectors.json`, and
`npm test -w @gogocash/contracts` runs today's code against them.

## The four rules

1. **Storage.** Each stored amount is copied as the exact decimal it prints
   as. Nothing is rounded or cut on the way.
2. **Scale.** Thai baht has 2 decimals. US dollars and the dollar tokens have
   6. Points are whole numbers.
3. **Arithmetic.** Sums are made in whole minor units, one total per currency.
   An amount with more decimals than its scale is cut toward zero, never
   rounded. A reversal is cut toward zero too, so it cancels its line exactly.
4. **The check.** The same calculation runs on both databases, and the switch
   needs zero differences. A stored value that is not exact at its scale is
   listed, never adjusted.

## One point he must decide when he signs

Today's code is not a pure cut. It has a guard for binary dust: a value that
sits within a millionth of a satang below the next satang counts as that
satang. Without it, `9.1 x 0.7` would lose a satang.

| Stored value | Where it comes from | Today (with the guard) | A pure cut |
| --- | --- | --- | --- |
| 6.369999999999999 | 9.1 x 0.7 | 6.37 | 6.36 |
| 0.07999999999999999 | 0.08 with dust below | 0.08 | 0.07 |
| 0.33499999999999996 (6 decimals) | 0.5 - 0.165 | 0.335000 | 0.334999 |

- **A, recommended: keep the guard.** Balances on Postgres equal today's
  balances to the satang. The vectors are written this way.
- **B: a pure cut.** Simpler to state, but a balance that holds such a value
  changes by one satang at the switch, and the check in rule 4 would then
  report a difference that the rule itself caused.

How many stored amounts are of this kind is not known. The balance check of
the layer counts them before the switch.

## What the vectors found about today's code

- The cut code agrees with the rule on every vector, also above 68 million
  baht and up to the largest exact amount.
- The rounding code (`toSatang`, `toMinorUnits`) answers differently on
  amounts with more decimals than the scale: it rounds, and one of them
  refuses a negative amount. That is by design: it is meant for amounts
  already at their scale. Each difference is listed in the vector file with
  its reason. Nothing is changed here.
- The database-side versions of the cut still multiply in binary, so they can
  lose a satang above about 68 million baht
  (`apps/api/src/withdraw/cut-money.ts`). They are not tested here: that needs
  a real MongoDB and is a follow-up.

## Not in this rule

- The balance calculation that runs on both databases. It comes with the
  data-access layer.
- Any change to a helper.
