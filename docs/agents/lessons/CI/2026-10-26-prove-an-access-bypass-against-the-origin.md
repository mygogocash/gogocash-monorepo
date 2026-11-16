# Prove an Access bypass against the origin, and save the expression in Edit expression

- Lesson: In the Cloudflare rule builder the default field is URI Full with a wildcard. Pasting an expression there stores a literal that matches nothing. Use Edit expression, then read the rule list. Saving an Access policy does not create the application, and a zone missing from the domain dropdown needs the custom input. Prove a bypass with HTTPS to the challenge path: the origin's own 403 with an origin request id. An Access 302 only proves the edge answered.
- Why: On 26 Oct the ACME bypass was built that way, and a toast covered the Create button. By about 11:40 ICT the preview certificate had renewed and the Full rule was deleted, leaving the zone on Full (strict). macOS LibreSSL has no -verify_hostname; curl is the check.
- Source: #6655 (this PR), coordinator's notes, 26 Oct
