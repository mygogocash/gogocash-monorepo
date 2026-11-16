# Two copy lookups can show different translations

- Lesson: Before editing a second key that shares an English string, grep for that key used as an id (`id: "<key>"`) and pin both paths; tc() maps English to the first key that holds it. CustomerRouteState and CustomerAccountResourceState read the catalog by react-intl id.
- Why: On 11 Nov the English "Something went wrong. Please try again." rendered two different translations through tc() and through the id mobileStateErrorBody; 136 English values sit on two or more keys, and 24 of those differ in the overlay; tc("Cashback") follows missingOrdersQuickCashback, not the Cashback key. A review caught a plan that called the second copies never shown. Aligning them would have changed live error copy.
- Source: #6655 (this PR), coordinator's notes, 11 Nov
