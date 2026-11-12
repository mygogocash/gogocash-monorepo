# Patch a route query the page does not own

- Lesson: A redesign page that the router selects with an existing query (`/brands?tab=deeplink`) must change its view through `useAddressView`'s patch (`replace`, `openRecord`). A href built from only the page's own keys drops `tab`, and the route renders the classic page. Pin `tab` across Show, Next, open and a bad-size correction.
- Why: `patched()` starts from the current href, so `tab` survives. A fresh `?page=&size=&open=` does not, and the deeplink board disappears on the next view change.
- Source: #5707
