# The money rule for the database move

**Status:** a draft for the founder's signature (D11 in the Plan on #2137).
No claim that the two databases agree is made before he signs it. One point
is already decided: the guard (option A below; his words "#6350: A" on 15
Nov 2026, recorded on #6350). The four rules as a whole still wait for his
signature.

The vectors that put this rule in numbers are in
`packages/contracts/src/money-vectors.json`, and
`npm test -w @gogocash/contracts` runs today's code against them.

## The four rules

1. **Storage.** Each stored amount is copied as the exact decimal it prints
   as. Nothing is rounded or cut on the way.
2. **Scale.** Thai baht has 2 decimals. US dollars and the dollar tokens have 6. Points are whole numbers.
3. **Arithmetic.** Sums are made in whole minor units, one total per currency.
   An amount with more decimals than its scale is cut toward zero, never
   rounded, with the one exception of the guard below. A reversal is cut
   toward zero too, so it cancels its line exactly.
4. **The check.** The same calculation runs on both databases, and the switch
   needs zero differences. A stored value that is not exact at its scale is
   listed, never adjusted.

## The guard: decided on 15 Nov 2026 (option A)

Today's code is not a pure cut. It has a guard for binary dust, so that
`9.1 x 0.7` does not lose a satang. Rule 1 still holds: the stored value is
copied exactly. The guard only says how such a value counts in a sum.

| Stored value                     | Where it comes from      | Today (with the guard) | A pure cut  |
| -------------------------------- | ------------------------ | ---------------------- | ----------- |
| 6.369999999999999                | 9.1 x 0.7                | 6.37                   | 6.36        |
| 0.07999999999999999              | 0.08 with dust below     | 0.08                   | 0.07        |
| 0.33499999999999996 (6 decimals) | 0.5 - 0.165              | 0.335000               | 0.334999    |
| 7922.128823999999 (6 decimals)   | 8396.133396 - 474.004572 | 7922.128824            | 7922.128823 |

The two scales have different guards today:

- **At 2 decimals:** read seven more digits below the satang. If they are
  9999995 or more, the amount counts as the next satang. So 0.009999995 is one
  satang, and 0.009999994 is none.
- **At 6 decimals:** the amount is multiplied by a million in binary and
  settled at a thousandth of a millionth. So 0.9995 of a millionth or more
  counts as the next millionth.

### What was measured

An earlier draft of this page recommended one rule for both scales: the
seven-digit guard. A cross-review showed that it loses a millionth on
ordinary amounts, and that recommendation is withdrawn. The numbers below
come from `packages/contracts/src/money-guard-measure.test.ts`, which runs
with the contracts tests, and from the same measurement on 200,000 samples
per range. Each sample is a sum or a difference of two amounts that are exact
at the scale, the second below 1,000. A guard loses when it answers one unit
below the exact sum. No guard here answered above it.

| Guard                             | Scale      | Holds (no sample lost) | Loses                                                   |
| --------------------------------- | ---------- | ---------------------- | ------------------------------------------------------- |
| Today's                           | 2 decimals | below 10,000,000       | 5.8% of samples from 10 to 100 million, about 13% above |
| Today's                           | 6 decimals | below 4,000,000        | 12.5% of samples from 4 million up                      |
| Seven digits (the withdrawn rule) | 6 decimals | below 2,048            | 0.3% from 2,048 to 4,096, 7.7% to 8,192, 12.5% above    |

Why a guard stops holding: a double prints at most 17 digits. The larger the
amount, the fewer digits are left below the satang or the millionth, and from
some size the dust can no longer be told from a real fraction by looking at
the value alone.

Two more facts:

- **Today's 2-decimal cut loses a satang from 10 million baht.** This is in
  the code that runs today, and it was not known: 93645602.46 - 954.12 prints
  as 93644648.33999999 and is cut to .33. It needs a single amount of 10
  million baht or more that also carries dust. Whether any exists is not
  known. It has its own ticket (#6484); it is not fixed here.
- **Today's 6-decimal guard also carries a real fraction.** 0.0000019996 is
  counted as two millionths. Such a value has ten decimals written out, so it
  is not dust. The most it adds is one millionth of a dollar.

### The options he chose from

- **A, chosen: today's guards, each inside its ceiling.** The rule is
  defined for a single amount below 10,000,000 at 2 decimals and below
  4,000,000 at 6 decimals. Inside the ceiling, balances on Postgres equal
  today's to the last unit, and the measurement found no loss. At or above
  the ceiling an amount must be exact at its scale; one that is not is listed
  for a person, as rule 4 already says, and is never adjusted. The vectors
  are written this way. Cost: the 6-decimal guard keeps carrying a real
  0.9995 of a millionth, and Postgres has to reproduce both guards (the
  2-decimal one on digits; the 6-decimal one as "0.9995 of a millionth or
  more").
- **B: a pure cut.** Simpler to state, but a balance that holds dust changes
  by one unit at the switch, and the check in rule 4 would then report a
  difference that the rule itself caused.
- **C: a new guard that holds at every size.** One candidate was tried: the
  amount counts as exact when it is exact at 15 significant digits, or when
  the seven-digit guard carries it. On the sums above it lost nothing in any
  range. But from 4 million it rounds a product up, and it still loses on a
  difference of two large amounts. It would also change today's answers
  below the ceilings. It is a design of its own, not a wording choice.

What is not known, and decides how much any of this matters: the largest
stored amount per currency, and how many stored amounts are not exact at
their scale. The balance check of the layer counts both before the switch.
One limit holds for every option: no rule that looks at one value can repair
a difference of two large amounts made in binary. That is why rule 3 makes
sums in whole minor units.

## What the vectors found about today's code

- **At 2 decimals** the cut code agrees with the rule on every exact amount,
  also above 68 million baht and up to the largest exact amount. On an amount
  from 10 million that carries dust it loses a satang (three such amounts are
  in the vector file as failures of today's code).
- **At 6 decimals** the cut code agrees on exact amounts up to 8,388,608 (2
  to the power 23). From there it can be one millionth off, on amounts that
  are exact and need no cut at all: 8388678.376786 comes out as
  8388678.376785. Four such amounts are in the vector file as failures of
  today's code, and two more that carry dust from 4 million. It is a defect
  in the helper, not a choice. It is not fixed here; it has its own ticket
  (#6377). With option A these amounts are above the ceiling.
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
