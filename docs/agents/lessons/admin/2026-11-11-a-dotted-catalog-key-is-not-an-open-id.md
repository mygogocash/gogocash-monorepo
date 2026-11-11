# A dotted catalog key is not an open id

- Lesson: Keep a catalog event key that contains a dot in a page-owned query (`message` on transactional emails). Do not store it in `open`, and do not strip `open` from that page's correction. Build the href from the current address so a route-owned key such as `tab` stays.
- Why: `useAddressView` accepts `open` only as letters, digits, `_` and `-`. Every transactional-email key has a dot (`cashback.tracked`), so putting it in `open` makes the kit remove it and the copied link never opens the message. A second strip of `open` hides a mutant of the kit.
- Source: #5707
