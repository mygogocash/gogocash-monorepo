# Build an ObjectId before a compensation findOne

- Lesson: A compensation read on walletadjustments builds `new Types.ObjectId(memberId)` before `findOne`. A member id passed as text finds no ObjectId-stored compensation on MongoDB.
- Why: On #6836, mutant A17 (the member passed as text) failed 19 MongoDB contract tests, and 4 recorded steps stored the order as pending instead of quarantined order_compensated.
- Source: #6836 (compensation read), 21 Nov 2026
