/**
 * A length as the API's `@MaxLength` counts it. class-validator's `maxLength`
 * calls validator's `isLength`, which counts UTF-16 units, less one per
 * surrogate pair and per emoji presentation mark (U+FE0E, U+FE0F) that
 * follows a character. Each Thai vowel and tone mark counts as one, so Thai
 * runs longer here than it reads ("สวัสดี" is 6, not 4).
 */
export function serverLength(text: string): number {
  const presentation = text.match(/[^\uFE0F\uFE0E][\uFE0F\uFE0E]/g) ?? [];
  const pairs = text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g) ?? [];
  return text.length - presentation.length - pairs.length;
}
