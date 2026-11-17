# A localhost preflight must lose its production CORS header

- Lesson: After promoting the CORS change, a preflight with `Origin: http://localhost:3000` against the production API must return no `access-control-allow-origin`. Point Expo web at the preview API. Production still trusts 7 staging origins, 2 of them Firebase-hosted; that was noted out of scope.
- Why: #4095 cut the list from 22 origins to 18 outside production and 13 in production. The app docs still pointed Expo web on localhost at the production API, which that list now refuses.
- Source: #4095
