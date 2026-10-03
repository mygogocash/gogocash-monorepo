export {
  BSON_TYPE,
  BsonWalkError,
  MAX_DEPTH,
  validateDocument,
  walkDocument,
} from "./bson-walk";
export type { BsonElement, BsonWalkErrorCode } from "./bson-walk";
export { equivalentV1, RELATION_V1 } from "./equivalence";
export type {
  BsonTypeNameV1,
  DiffKindV1,
  DiffV1,
  EquivalenceOptionsV1,
  EquivalenceResultV1,
} from "./equivalence";
export {
  applyDisposition,
  DispositionError,
  DispositionRegisterError,
  parseDispositionRegister,
  sensitivePatternIds,
  UnregisteredFieldError,
} from "./apply-disposition";
export type {
  ApplyDispositionOptions,
  Decision,
  DispositionErrorCode,
  DispositionRegister,
  DispositionRegisterErrorCode,
  DispositionRow,
  SensitiveExemption,
  SensitivePattern,
} from "./apply-disposition";
