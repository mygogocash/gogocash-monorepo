# A retry must not focus a parked or disabled field

- Lesson: Before a lookup retry focuses its field, skip that focus when the field is disabled or sits in a dialog that is closed, hidden, or inert but still mounted. If focus still throws, catch it so the retry itself still runs.
- Why: A 429 countdown calls the same handler as Try again. Focusing a parked palette pulls the caret into a dialog the admin has left, and focusing a disabled combobox throws InvalidStateError, which stops the retry.
- Source: #6140
