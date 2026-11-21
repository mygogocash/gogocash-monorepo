# A write by the id of the row the service read passes the port's text id to Mongoose

- Lesson: When a moved service wrote back by the `_id` of a row it had read (`updateOne({ _id: offer._id }, ...)`), let the port's row carry that id as its hex text and let the adapter's write hand the text to Mongoose as it is: the schema's ObjectId path casts it back to the ObjectId main sent, so the wire command is the same, and a hand-built spec whose stand-in stored a text id and pinned `toHaveBeenCalledWith({ _id: '<hex>' })` passes unchanged. Building `new Types.ObjectId(id)` in the adapter changes that argument; keep it only on a Mixed path, where Mongoose casts nothing.
- Why: Save link and Get best rate's refresh moved into the commission adapter with no expectation of `commission-management.service.spec.ts` edited, and the recorded `update offers {_id}` commands replay byte for byte.
- Source: #6402 Part 41 (`admin/commission-management/commission-management.mongo.adapter.ts`)
