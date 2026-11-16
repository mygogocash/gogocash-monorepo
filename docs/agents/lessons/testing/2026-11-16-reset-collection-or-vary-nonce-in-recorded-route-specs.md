# Reset the collection or vary the nonce per step in recorded route specs

- Lesson: In recorded route specs that stub `randomBytes`, reset the collection or vary the nonce on every step, and re-record against the pre-move code.
- Why: Stubbing `randomBytes` to one fixed nonce without clearing the collection between steps causes later steps to record a duplicate-key HTTP 500 instead of the scenario each step names.
- Source: #6643
