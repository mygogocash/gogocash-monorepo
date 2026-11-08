# CountryPicker

A 36px button that opens a list of the admin's countries, all of them first. It narrows the section or page it sits on to one country.

## When to use

- A section or page that shows one country at a time or all of the admin's countries: the dashboard's "How the platform did", and pages 31, 32, 52, 56 and 72.

Not for:

- The Brands list's country tabs. Brands keeps its own picker (`apps/admin/src/redesign/brands/CountryPicker.tsx`, one link per country).
- Choosing a country to save in a form. Use a FormField select.

## What you provide

- `countries`: `{ code, name }` in order, only the countries the admin may see.
- `value`: the picked ISO-2 code, "" for all of them.
- `onChange(code)`: called only when the pick changes.
- `allLabel`: "All countries" for an admin who sees every market, else "All your countries".

## Anatomy and sizes

- Button: 36px, `surface-raised`, 1px `line` border (`accent` once a country is picked, `accent` with a 1px ring while open), `radius-md`; a 16px globe, "Country" in `ink-muted`, the picked name in 500, a chevron.
- List: 232px wide, 40px below the button, right aligned, `surface`, 1px `line`, `radius-lg`, `shadow-dialog`, 4px padding. Rows 32px, `radius-sm`: the name, the ISO-2 code in `caption` `ink-faint`, and a check on the picked row (`accent-tint`, bold). A hairline under "all of them".

## Keyboard and screen readers

- A button with a listbox popup. Down arrow on the button opens it on the picked country.
- Up and down arrows, Home and End move; Enter or a click picks. Escape closes it and focus returns to the button, inside a Dialog too (the next Escape closes the dialog); Tab closes it and moves on; a click outside closes it.

## Do / Don't

- Do list only the countries the admin may see, so the API is never asked for one it refuses.
- Don't use it to change data; it only narrows the view.

## Source

- `apps/admin/src/redesign/ui/CountryPicker.tsx` and its test, moved from `apps/admin/src/redesign/dashboard/` by #4352.
- `docs/design/admin-redesign/canvas/project/Dashboard.dc.html` and `DashboardCountry.dc.html` (the country menu, board 1C).
