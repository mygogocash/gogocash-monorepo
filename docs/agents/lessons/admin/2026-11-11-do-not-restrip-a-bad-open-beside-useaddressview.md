# Do not strip a bad `open` again beside `useAddressView`

- Lesson: Leave a bad `open` to `useAddressView` (`redesign/ui/useAddressView.ts`). A page that rewrites the same value with its own correction hides a mutant, because breaking either copy stays green. Pin the strip with a page test that renders on a bad `open` and waits for the address.
- Why: `adminGuideCorrection` copied the kit's strip. Mutating one copy was masked by the other, so the helper's unit test never proved the page.
- Source: #6156 review (M1)
