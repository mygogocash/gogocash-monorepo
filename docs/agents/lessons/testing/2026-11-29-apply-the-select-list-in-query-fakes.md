# Apply the select list in query fakes

- Lesson: Have a service-spec fake apply the adapter's projection, including MongoDB's handling of `_id` for an inclusive select.
- Why: The #7125 fake returned full offer rows and hid a missing source projection from service tests.
- Source: #7125
