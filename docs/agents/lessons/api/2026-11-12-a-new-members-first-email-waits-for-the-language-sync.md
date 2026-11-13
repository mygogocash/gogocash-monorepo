# A first email to a new account waits for the language sync, not the sign-in call

- Lesson: Send an email that must read in the member's language from the language sync (`PATCH /user/locale`), not from registration or sign-in. The app puts no language in the registration body; `User.locale` stays the schema default `en` until that sync, which the app calls at every sign-in. Because every member syncs at every sign-in, gate that trigger on the account's age (the creation time an ObjectId carries) as well as on the switch.
- Why: A welcome sent at registration would reach every new Thai and Vietnamese member in English, and a language-sync trigger with no age gate would email every existing member the day the switch goes on (#5726 slice 5.6).
- Source: #5726 (slice 5.6, welcome email)
