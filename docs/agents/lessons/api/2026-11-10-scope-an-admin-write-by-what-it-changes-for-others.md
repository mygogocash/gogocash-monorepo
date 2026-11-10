# Scope an admin write by what it changes for others, not by the market its body names

- Lesson: Before you pick the guard for an admin write, read everything its service writes, not only the row its body names. When a side effect reaches other markets or other admins, the write is a global one and takes the head-office-only check (`requireGlobalSettingWrite`), even though the body carries a single country; a write whose whole effect is the named country's own record takes `requireAdminGeoAccess` plus `assertInScope([country])` instead.
- Why: `POST /admin/countries` names one country, but `CountriesService.create` also adds it to the `sea` region, so every region lead assigned to that region gains it. A per-country check would have let a country team decide what every region lead can see, while `PATCH /admin/app-chrome` and `PUT /admin/home-layout` change only the row of the country they name.
- Source: #5650
