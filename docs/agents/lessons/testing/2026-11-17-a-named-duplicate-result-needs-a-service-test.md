# A named duplicate result needs a service test

- Lesson: When a service branch changes from catching a store error to reading a named port result (`duplicate`), add a CI-run service test with a stub port that returns that result. The contract pins only the adapter's half.
- Why: In #6663, `link()` could ignore `duplicate`, throw another error or message, or re-attribute for the loser, and every test stayed green.
- Source: #6663
