# A private method named save is a model write

- Lesson: Once a module is on `MODULES_BEHIND_THE_LAYER`, do not name a method `save`. The lint refuses every property access whose name is exactly `save`, including `this.save(`. Name the private helper something else. A public `Service.save` that is not a document write needs a named exception, as the shop-orders watch does.
- Why: The rule stops a Mongoose document `.save(` from hiding in a listed module. It does not know that `this.save` is a local method. Saved shops failed the repository lint on `this.save(` at the two public entry points.
- Source: #6397
