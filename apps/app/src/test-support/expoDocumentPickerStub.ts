export async function getDocumentAsync(): Promise<{
  canceled: true;
  assets: null;
}> {
  return { canceled: true, assets: null };
}
