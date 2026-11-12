# A Back that closes a record must forget the state a modal keeps for it

- Lesson: When a record panel keeps state for a modal opened from it (the message whose email preview is open), forget that state when the open record changes or closes, with the same render-phase "shown key" check the page uses for its own pins. Test it with the browser's Back while the modal is open, then open the same record again: the modal must stay shut.
- Why: Once the record is in the address, Back closes the panel without going through the modal's own `onClose`, so the modal's key stayed set and the preview opened uninvited the next time that message was opened. Before the address, Back left the page and the state went with it.
- Source: #6196 review (M1, second round)
