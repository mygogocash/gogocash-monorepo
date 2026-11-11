# Classic layouts ignore a guide-only mask

- Lesson: A hide-amounts change that only the guide pages read still shows real balances on classic Wallet, Profile, the header pill, and MyCashback. Render tests pin EXPO_PUBLIC_DESIGN_MIX to none, so 390 is classic phone and 1024+ is the desktop shell. Prove both widths with the choice stored as hidden.
- Why: The guide eye shipped first. Wide windows and design-mix off never mount those pages, so the same key looked done while 633.60 and 3,180.24 stayed on screen.
- Source: #5933
