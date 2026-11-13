# A Mixed-to-ObjectId switch reaches only the call sites that go through the Mongoose model

- Lesson: Before you switch a Mixed id path, sort its call sites into two kinds. A query or write through the Mongoose model casts, so the switch changes it: check those for a string id. A `connection.collection(...)` call (the native driver), an aggregation `$match` and an update pipeline never cast, so the switch leaves them alone. Search for the model name (`@InjectModel(Model.name)`) and for the collection name or its constant, and read both lists.
- Why: `affiliate_mint_reservations` is used by seven files through the native driver (five services and two scripts) and by two files through the model (the PDPA export and the mint-ledger retention read), and both model sites already pass ObjectIds, so its switch changes nothing at runtime. Searching for one name alone makes a safe switch look risky or a risky one look safe.
- Source: #2867 (affiliate_mint_reservations slice)
