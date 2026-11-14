# A new save field waits until the write accepts it

- Lesson: Do not send a new field from an admin client until the API DTO decorates it and the save treats it as a precondition, not as one of the settings. The global pipe uses forbidNonWhitelisted, so an unknown field is a 400 on every save of that form. On the referral programme, any field besides referral_bonus_paused and hold_reason makes a Pause a mixed save and refuses it. Leave the field out until the write compares it and answers 409. An omitted or null value stays last-write-wins, which is how an older admin keeps saving.
- Why: Sending expected_updated_at from the referral pages before SaveReferralProgrammeDto allows it turns every programme save into a 400. A Pause that carries the field is refused as a mixed save before any version check can run, so the emergency brake stops working on the new admin while a stale save from an old admin can still land.
- Source: #5263
