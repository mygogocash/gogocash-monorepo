# A new port needs its own line in the module's DI spec

- Lesson: When a Part adds a port to a Nest module, add the port to the module's existing DI spec in the same Part: resolve it through the module, check its adapter class, read the adapter's own model field and compare it with that model's token, and check the service holds that same instance. Give each registered model its own stand-in, so a crossed model fails. Direct contract and service specs build the adapter by hand and cannot see the wiring.
- Why: In #7411 (#6403 Part 8r) the member adapter's `@InjectModel(User.name)` could be changed to `@InjectModel('Point')` and every spec PR CI runs still passed (117/117), because the DI spec checked the module's other three ports and not this one. Only the rewarded-ads replay, which runs against real MongoDB and not in PR CI, failed (HTTP 401 on four check-in steps). Search all recorded specs for the changed module before you say no replay reaches it.
- Source: #7411
