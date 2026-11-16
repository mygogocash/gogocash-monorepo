# A planned analytics event sends nothing

- Lesson: Add an event to ACTIVE_EVENTS before calling it shipped, and prove delivery with a test that does not mock the bus. A plan that says "no schema change needed" is wrong while the name is still planned.
- Why: metadata.ts marks a name planned unless it is in ACTIVE_EVENTS, and the app bus no-ops planned events after a console warning. Four onboarding events were declared and planned, and no app code emits them; onboarding_completed also routes to GA; empty_state_shown is active, but only CustomerRouteState sends it. GuideEmptyState sends nothing. A mocked test of that plan stayed green while the funnel would have sent nothing.
- Source: #6655 (this PR), coordinator's notes, 11 Nov
