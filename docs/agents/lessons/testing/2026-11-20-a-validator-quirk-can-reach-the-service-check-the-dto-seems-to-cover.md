# Probe what the DTO lets through before calling a service check unreachable

- Lesson: Before naming a service-level check unreachable behind its DTO, run the validator on the odd inputs: `IsMongoId` passes `0x` plus 22 hex digits and any letter case, and `IsNumberString` passes a 400-digit number that reads as Infinity. The service regex and its finite-number check refuse both, so each is a real step that kills the mutant of the service clause. Only what no input can reach (an empty string the DTO refuses) is a named equivalent.
- Why: Three survivors (the user id message, the min score and max score reads) looked covered by the DTO until the validator was run on those inputs; a 400-digit bound and a hex-prefixed id each produced the service's own 400 and recorded its own message.
- Source: #6402 Part 20
