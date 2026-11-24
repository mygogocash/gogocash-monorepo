# List every data hook before deleting a component

- Lesson: Before deleting a component, list every data hook it calls, not only what it renders. A hook such as useProductAccessMe also fills a per-session cache that other screens read on their first render, so check which designs still mount another caller.
- Why: On #6838, GoGoSpendHomeStrip's useMarketSpendEnabled() was the mobile legacy Home's only product-access read whenever the homeServiceGrid design piece is off.
- Source: #6838 (deleted home strip), 21 Nov 2026
