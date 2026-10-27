/**
 * The stored forms a conversion id may take. A numeric id is tried as a number
 * and as text, so a ledger row typed either way is still found.
 */
export function conversionIdForms(value: unknown): unknown[] {
  const text = String(value);
  const forms: unknown[] = [value, text];
  const asNumber = Number(text);
  if (Number.isSafeInteger(asNumber) && String(asNumber) === text) {
    forms.push(asNumber);
  }
  return forms;
}
