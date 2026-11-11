# An exact ID keeps Find linked records active after lookup results land

- Lesson: In the command palette, the default active option (nothing moved) is the first row. Lookup results land above Find linked records, so an exact ID's Enter opens the first result once the answer arrives. When the typed text is an exact ID, keep Find linked records as that default until the admin moves.
- Why: A pasted payout ID opened Find linked records at about 200 ms and the owner's Withdrawals at about 600 ms (#4354). The slice-1 Enter tests mock an empty lookup, so they stay green.
- Source: #6118
