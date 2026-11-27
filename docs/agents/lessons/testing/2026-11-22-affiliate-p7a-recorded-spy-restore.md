# Recorded hide steps must restore updateMany spies per step

- Lesson: On `hideProgrammesMissingFromFeed` failure recordings, restore `updateManySpies` at the start of `seedHideWorld`, bind `offerUpdateMany` when the Offer model is created, and pass through with `offerUpdateMany.apply(this, args)` so steps 14 and 15 reject the second and third writes—not the first.
- Why: `offers.updateMany.bind(offers)` while a spy is active re-enters the spy and consumes the wrong mock queue; recordings showed zero updates and live rows still `available`.
- Source: #6895 review `6895-796270f.md` (mutants A41, A42)