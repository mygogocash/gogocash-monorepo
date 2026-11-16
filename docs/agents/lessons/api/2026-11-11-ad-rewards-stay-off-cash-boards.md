# Ad rewards stay off cash-prize boards

- Lesson: Rewarded-ad points (`ad_reward`) must never feed a score that pays cash, such as the GoGoQuest board. AdMob bans cash rewards "under any circumstance" and allows points only when they cannot turn into money. When a deliberate exclusion looks like a bug ("ad points don't count"), check the outside rule (ad network, store, payments) before removing it.
- Why: On 11 Nov 2026 the Quest page promised "+10 points each time" for ads, so the first fix proposed was to count ads on the board. A design check found the AdMob policy (https://support.google.com/admob/answer/7313578), and the founder chose truthful copy instead.
- Source: #6234, Quest ads report, 11 Nov 2026 (`knowledge/rewards/rewarded-ads.md`, "Never a quest score")
