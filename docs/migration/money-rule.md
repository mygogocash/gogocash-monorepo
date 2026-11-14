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
   rounded, with the one exception of the guard below. A reversal is cut
   toward zero too, so it cancels its line exactly.
4. **The check.** The same calculation runs on both databases, and the switch
   needs zero differences. A stored value that is not exact at its scale is
   listed, never adjusted.

## One point he must decide when he signs

Today's code is not a pure cut. It has a guard for binary dust, so that
`9.1 x 0.7` does not lose a satang. Rule 1 still holds: the stored value is
copied exactly. The guard only says how such a value counts in a sum.

- **At 2 decimals:** read seven more digits below the satang. If they are
  9999995 or more, the amount counts as the next satang. So 0.009999995 is one
  satang, and 0.00999999 is none.
- **At 6 decimals:** today's code does something else. It multiplies by a
  million in binary and settles the result at a thousandth of a millionth.
  That is not a rule Postgres can copy digit for digit, and it is wrong for
  large amounts (see below).

| Stored value | Where it comes from | Today (with the guard) | A pure cut |
| --- | --- | --- | --- |
| 6.369999999999999 | 9.1 x 0.7 | 6.37 | 6.36 |
| 0.07999999999999999 | 0.08 with dust below | 0.08 | 0.07 |
| 0.33499999999999996 (6 decimals) | 0.5 - 0.165 | 0.335000 | 0.334999 |

- **A, recommended: keep the guard, the same digit rule at both scales.**
  Balances in baht on Postgres equal today's to the satang. The vectors are
  written this way. At 6 decimals the rule reads seven more digits below the
  millionth: 9999995 or more counts as the next millionth. So
  0.33499999999999996 is 0.335000, and 0.334995 stays 0.334995. Today's
  6-decimal code does not follow this rule; bringing it to the rule is the
  same change that fixes #6377.
- **B: a pure cut.** Simpler to state, but a balance that holds such a value
  changes by one satang at the switch, and the check in rule 4 would then
  report a difference that the rule itself caused.

How many stored amounts are of this kind is not known. The balance check of
the layer counts them before the switch.

## What the vectors found about today's code

- **At 2 decimals** the cut code agrees with the rule on every vector, also
  above 68 million baht and up to the largest exact amount.
- **At 6 decimals** the cut code agrees up to 8,388,608 (2 to the power 23).
  From there it can be one millionth off, on amounts that are exact and need
  no cut at all: 8388678.376786 comes out as 8388678.376785. Four such
  amounts are in the vector file as failures of today's code. It is a defect
  in the helper, not a choice. It is not fixed here; it has its own ticket (#6377).
- The rounding code (`toSatang`, `toMinorUnits`) answers differently on
  amounts with more decimals than the scale: it rounds, and one of them
  refuses a negative amount. That is by design: it is meant for amounts
  already at their scale. Each difference is listed in the vector file with
  its reason.
- The database-side versions of the cut still multiply in binary, so they can
  lose a satang above about 68 million baht
  (`apps/api/src/withdraw/cut-money.ts`). They are not tested here: that needs
  a real MongoDB and is a follow-up.
- A total is exact while its sum of minor units stays below 2 to the power
  53, about 90 trillion baht.

## Not in this rule

- The balance calculation that runs on both databases. It comes with the
  data-access layer.
- Any change to a helper.
