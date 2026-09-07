import { MULTER_FIELD_ARRAY_INDEX_LIMIT, multerLimits } from './multer-limits';

describe('multerLimits', () => {
  it('always sets fieldArrayIndexLimit so GHSA-535w-7cp7-47q4 is opted in', () => {
    expect(multerLimits().fieldArrayIndexLimit).toBe(
      MULTER_FIELD_ARRAY_INDEX_LIMIT,
    );
    expect(MULTER_FIELD_ARRAY_INDEX_LIMIT).toBe(1);
  });

  it('preserves fileSize while adding the array-index cap', () => {
    expect(multerLimits({ fileSize: 10 }).fileSize).toBe(10);
  });
});
