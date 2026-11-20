# Audit service toObject conversion helpers as dead code after plain-row port moves

- Lesson: After a move switches a port to return plain rows, check Babel coverage for service helpers that convert Mongoose documents (`toObject` branches) and list them as dead code with stale comments.
- Why: On #6822, `toPlainTopBrandOffer` (`offer.service.ts:318`) could no longer execute once the port returned plain rows, which only Babel coverage revealed because no spec fails on a dead branch.
- Source: #6822 (6822-a23a4d6)
