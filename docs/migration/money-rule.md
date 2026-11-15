# The money rule for the database move

**Status:** a draft for the founder's signature (D11 in the Plan on #2137).
No claim that the two databases agree is made before he signs it. On the
guard he chose option A ("#6350: A" on 15 Nov 2026). A review then corrected
four points of what he had been told, marked below, and he confirmed the
choice with them the same day ("#6350: A stands"; both recorded on #6350).
A later review found a fifth point: the 6-decimal ceiling he was given,
4,000,000, was too high. He chose 1,000,000 in its place ("#6350: A1", the
same day, recorded on #6350). The four rules as a whole
still wait for his signature.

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

## The guard: option A, chosen and confirmed on 15 Nov 2026

He chose option A ("#6350: A", recorded on #6350) on the description that
stood here that day. A fresh review of this PR then found four things that
description got wrong or left out. They are marked **Correction** below. They
do not change what option A is; they change what it promises. He read them
and confirmed: "#6350: A stands".

**Fifth correction, confirmed by him as A1.** After that confirmation a
second fresh review found that the promise of option A does not hold for the
whole range he was given at 6 decimals. From about 1,099,511.63 (2 to the power 40,
divided by a million) today's 6-decimal answer cannot always be read from the
digits: 1161126.4655229994 has less than 0.9995 of a millionth below the
millionth, and today's code still carries it. Postgres, reading the digits,
would not. Measured: no such value below that size in about 5.6 million
placed within 0.002 of the carry point; from there to 2 million about 2 in
100 of such values, and from 2 to 4 million about 5 to 7 in 100, depending
on how the samples are placed. So the 6-decimal ceiling is
**1,000,000**, not 4,000,000. He was given two ways: A1, the lower ceiling,
or A2, keep 4,000,000 and list every value from 1,099,512 whose digits are
within about 0.001 of the carry point. He chose A1: "#6350: A1". The vectors
and tests in this PR follow it.

Today's code is not a pure cut. It has a guard for binary dust, so that
`9.1 x 0.7` does not lose a satang. Rule 1 still holds: the stored value is
copied exactly. The guard only says how such a value counts in a sum.

| Stored value                     | Where it comes from      | Today (with the guard) | A pure cut  |
| -------------------------------- | ------------------------ | ---------------------- | ----------- |
| 6.369999999999999                | 9.1 x 0.7                | 6.37                   | 6.36        |
| 0.07999999999999999              | 0.08 with dust below     | 0.08                   | 0.07        |
| 0.33499999999999996 (6 decimals) | 0.5 - 0.165              | 0.335000               | 0.334999    |
| 7922.128823999999 (6 decimals)   | 8396.133396 - 474.004572 | 7922.128824            | 7922.128823 |

The two scales have different guards today. Both cut toward zero and are
symmetric: a reversal of a line with dust cancels that line exactly.

- **At 2 decimals:** read seven more digits below the satang. If they are
  9999995 or more, the amount counts as the next satang. So 0.009999995 is one
  satang, and 0.009999994 is none. This is a rule on the printed digits, and
  Postgres can apply it digit for digit.
- **At 6 decimals:** the amount is multiplied by a million in binary, the
  product is rounded to a thousandth of a millionth, and what is below the
  millionth is then dropped. In digits: more than 0.9995 of a millionth
  counts as the next millionth, and less than 0.9995 does not.
  **Correction:** at exactly 0.9995 the answer depends on the binary product
  and not on the digits. Of such values below 1,000, today's code carries
  about six in ten: 0.0000019995 is counted as 2 millionths, and
  296.8368449995 is not carried. So Postgres cannot reproduce today's answer
  there from the digits. A stored value with exactly that fraction (it needs
  ten decimals written out) is listed for a person, like a value above the
  ceiling.

### What was measured

An earlier draft of this page recommended one rule for both scales: the
seven-digit guard. A cross-review showed that it loses a millionth on
ordinary amounts, and that recommendation is withdrawn. The numbers below
come from `packages/contracts/src/money-guard-measure.test.ts`, which runs
with the contracts tests, and from the same measurement on 200,000 to
300,000 samples per range, repeated by a reviewer with its own code. Each
sample is a sum or a difference of **two** amounts that are exact at the
scale. A guard loses when it answers one unit below the exact sum. No guard
here answered above it.

| Guard                             | Scale      | No sample lost                       | Loses                                                                              |
| --------------------------------- | ---------- | ------------------------------------ | ---------------------------------------------------------------------------------- |
| Today's                           | 2 decimals | below 33,554,432 (2 to the power 25) | about 3% from there to 67 million, 8% to 134 million, about 12.5% from 100 million |
| Today's                           | 6 decimals | below 4,194,304 (2 to the power 22)  | about 12% from there up                                                            |
| Seven digits (the withdrawn rule) | 6 decimals | below 2,048                          | 0.3% from 2,048 to 4,096, 7.7% to 8,192, about 12.5% above                         |

Why a guard stops holding: a double prints at most 17 digits. The larger the
amount, the fewer digits are left below the satang or the millionth, and from
some size the dust can no longer be told from a real fraction by looking at
the value alone.

**Correction: this is a measurement of two amounts, and of nothing more.**
A long sum made in binary can be one unit short below those sizes, with dust
too large for any guard. Measured on sums whose total is below the ceilings:
sums of three or of ten amounts lost nothing; sums of fifty amounts lost
about 2 in 10,000 between 500,000 and 1,000,000 at 6 decimals, and about 4
in 10,000 between 5 and 10 million at 2 decimals. One of them: fifty amounts
whose exact total is 986015.695416 print as 986015.6954159994 and are cut to
986015.695415. No rule that looks at one stored value can repair that. This
is existing behaviour, and it is why rule 3 makes sums in whole minor units.
Three such values are in the vector file: the rule copies what is stored.

Two more facts:

- **Today's 2-decimal cut loses a satang on dust from 2 to the power 25
  (33,554,432 baht).** This is in the code that runs today, and it was not
  known: 93645602.46 - 954.12 prints as 93644648.33999999 and is cut to .33.
  It needs a single amount that large which also carries dust. Whether any
  exists is not known. It has its own ticket (#6484); it is not fixed here.
- **Today's 6-decimal guard also carries a real fraction.** 0.0000019996 is
  counted as two millionths. Such a value has ten decimals written out, so it
  is not dust. The most it adds is one millionth of a dollar.

### The options he chose from

- **A, chosen: today's guards, each inside its ceiling.** The rule is
  defined for a single amount below 10,000,000 at 2 decimals and below
  1,000,000 at 6 decimals (4,000,000 before the fifth correction). Both
  ceilings sit below the size where a sum of two amounts that lands near
  the larger one starts to lose
  (33,554,432 and 4,194,304), and the 6-decimal ceiling also sits below
  1,099,512, where today's answer stops being readable from the digits. At or above the ceiling an
  amount must be exact at its scale; one that is not is listed for a person,
  as rule 4 already says, and is never adjusted.
  **Correction, what A promises:** for every stored amount inside its
  ceiling, Postgres gives the answer today's code gives, so no balance moves
  at the switch. It does not promise that today's answer equals the exact
  total of the amounts that were once added to make that value (see the
  measurement above). The one exception inside the ceiling is a value exactly
  on the 6-decimal boundary, which is listed.
  **Correction, what A still needs:** an exact amount above the ceiling
  counts as itself, and today's 6-decimal cut gets some of those wrong from
  8,388,608 (#6377). He chose to fix it before the switch ("#6377: A", 15 Nov 2026,
  recorded on #6377), and it is fixed: an amount that prints with six
  decimals or fewer is now read from its digits, and no other answer
  changed. The 2-decimal cut has no such defect
  on exact amounts.
  Cost: the 6-decimal guard keeps carrying a real fraction above 0.9995 of a
  millionth, and Postgres has to reproduce both guards.
- **B: a pure cut.** Simpler to state, but a balance that holds dust changes
  by one unit at the switch, and the check in rule 4 would then report a
  difference that the rule itself caused.
- **C: a new guard that holds at every size.** One candidate was tried: the
  amount counts as exact when it is exact at 15 significant digits, or when
  the seven-digit guard carries it. On two-amount sums it lost nothing in any
  range. But from 4 million it rounds a product up, and it still loses on a
  difference of two large amounts. It would also change today's answers
  below the ceilings. It is a design of its own, not a wording choice.

What is not known, and decides how much any of this matters: the largest
stored amount per currency, how many stored amounts are not exact at their
scale, and how many sit exactly on the 6-decimal boundary. The balance check
of the layer counts all three before the switch.

## What the vectors found about today's code

- **At 2 decimals** the cut code agrees with the rule on every exact amount,
  also above 68 million baht and up to the largest exact amount. On an amount
  from 33.6 million that carries dust it loses a satang. Three such amounts
  are in the vector file as listed values, with today's answer and the exact
  one.
- **At 6 decimals** the cut code agrees with the rule on every exact amount
  up to about nine billion; above that no double holds every count of
  millionths, and the cut gives the nearest one.
  Until #6377 it could be one millionth off from 8,388,608 (2 to the power
  23): 8388678.376786 came out as 8388678.376785. The fix reads an amount
  that prints with six decimals or fewer from its digits. A test compares
  the cut before and after on more than five million amounts below that
  size, exact and with dust: no answer moved.
- A vector marked `listed` is one the rule does not compute: dust at or
  above a ceiling, or a
  value exactly on the 6-decimal boundary. It carries
  today's answer, so a change in the helper is still seen.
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
