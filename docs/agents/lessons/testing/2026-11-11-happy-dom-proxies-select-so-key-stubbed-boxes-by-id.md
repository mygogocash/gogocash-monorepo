# Key stubbed element boxes by id: happy-dom hands some elements back through a proxy

- Lesson: When a happy-dom test stubs `Element.prototype.getBoundingClientRect` from a Map, key the Map by the element's id (or tag) and not by the element: `this` inside the stub is not the object the test placed for a `select`, which happy-dom wraps in a proxy, so the lookup misses and the element has no box.
- Why: A select with a placed box read as 0 x 0, so the capture drew nothing for it, in a suite where every div and span worked.
- Source: #5710 (E4)
