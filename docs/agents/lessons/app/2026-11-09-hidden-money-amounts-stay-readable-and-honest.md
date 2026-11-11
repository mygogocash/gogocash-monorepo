# Hidden money amounts stay readable and honest on the device

- Lesson: Keep the show/hide choice in device-only `gogocash.hideAmounts.v1` (never the server). Masks keep the unit (`***** THB`, `฿*****`); the screen reader hears "Amount hidden", never asterisks; the eye's accessible name alone says the state (no pressed). Leave Withdraw enabled and always show real numbers on withdraw pages. Pin the launch read (`hydrateHideAmounts` from root layout) with a render test.
- Why: Members hide balances from people who can see the phone; a server flag, a pressed state, spoken asterisks, a disabled Withdraw, or a masked withdraw page would lie about what the eye does. Without a launch-read pin, a cold start can flash real amounts before the store loads.
- Source: #5929 (founder 9 Nov option A; R1 launch-read); follow-up scope #5933
