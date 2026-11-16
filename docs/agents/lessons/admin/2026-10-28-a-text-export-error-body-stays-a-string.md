# A text export leaves the error body as a string

- Lesson: When a client asks for text or CSV, parse an error body that arrives as a string (JSON.parse when the status is 400 or above) before reading data.message. A CSV parity test compares each row's cell count and values with the column constant by name, not the constant with itself.
- Why: Axios runs transformResponse on a rejected response, so exportConversionListCsv showed "Something went wrong..." for a 400 row-cap, a 403 and a 429 whose bodies were strings. Browsers also strip a leading UTF-8 BOM from XHR text, while a mock that returns a JSON string keeps it.
- Source: #4426
