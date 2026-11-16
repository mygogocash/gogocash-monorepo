# Compile the real module and an importing module in Nest DI tests

- Lesson: When a module wires a port, compile the real module in a Nest DI test (for example `operatorModule()`, not only its provider list). Compile a module that imports it when the provider must be exported. Do the same for an `@Optional()` port.
- Why: CI unit suites do not boot Nest, so a dropped port provider stayed green until a DI compile test was added. Resolving the provider list missed a broken `operatorModule()`. `moduleRef.get` still resolves a provider that was dropped from exports. An `@Optional()` service boots silently if its module import is dropped.
- Source: #6582, #6599, #6608, #6617, #6628
