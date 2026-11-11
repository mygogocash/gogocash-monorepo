import type { Model } from 'mongoose';

type User = { _id: string; email: string };

/** Typecheck-only. A null projection must still expose every document field. */
export async function nullProjectionKeepsEmail(
  model: Model<User>,
): Promise<string> {
  const doc = await model.findOne({}, null).exec();
  const lean = await model.findOne({}, null).lean().exec();
  const email: string = doc.email;
  const leanEmail: string = lean.email;
  return email + leanEmail;
}
