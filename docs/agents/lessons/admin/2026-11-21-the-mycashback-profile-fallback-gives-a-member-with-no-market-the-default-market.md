# The MyCashback profile fallback reads a member as a hydrated document, so a missing market reads as the default

- Lesson: `AdminService.getMyCashBackUser` falls back to `UserService.getBalanceMyCashback` when the id is no account, and that method reads the member with `findOne` WITHOUT `.lean()`: the schema default `market: 'TH'` fills a missing market, so a country team for TH reads the linked accounts of a member with no stored market, while `updateUser` and the account's owner read (both `.lean()`) see no market and refuse (403). A blank market is stored text, not a missing field, and is refused on all three paths. A Part that moves the fallback to a lean port read must keep the default or change the answer on purpose.
- Why: Recorded in #6865 step 1 (steps 252 and 255 against 132 and 242): the same member, no stored market, is refused on `update-user/:id` and on a profile read by account id and read on the fallback by member id.
- Source: #6865
