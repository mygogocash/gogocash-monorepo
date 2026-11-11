# A panel that follows its row keeps `open` when the filter or the last page changes

- Lesson: On a list whose side panel follows the reloaded row, a Country or Status change and the automatic step back to the last page of rows replace the address and leave `open` in place. Do not copy Withdraw, which clears `open` on those writes, and do not replace the whole address with a freshly built href: that drops `open`. A test of the render before the address lands must `fireEvent.click` and assert the panel before `await landed()`: `userEvent.click` flushes the lag timer, so the address has already landed and a mutant that hides the row on that render stays green.
- Why: Building a new conversions href on a Country change dropped `open`, and the panel test kept asserting a detached node that still said Approved. The lag test used `userEvent.click`, so removing "show the picked row while `openId` is still null" still passed.
- Source: #5707 (S13 conversions; the Withdraw pattern is #5782)
