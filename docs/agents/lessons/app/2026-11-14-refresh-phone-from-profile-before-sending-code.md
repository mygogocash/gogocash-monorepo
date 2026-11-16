# Refresh the account phone from `/user/profile` before sending a change-phone code

- Lesson: Before texting a verification code in the change-phone sheet, read `GET /user/profile` (`verified_phone_e164`, else `mobile`) and refresh the session if it differs from the device's cached copy.
- Why: Trusting the device's copy texted the old number when the account's phone had changed on another device, failing the #6317 review (finding F1).
- Source: #6364 (#6317)
