# The local API allows only the app dev origin

- Lesson: The local API allows only the :8081 origin.
- Why: A second Expo server on :8082 gets CORS errors and empty pages.
- Source: #5990
