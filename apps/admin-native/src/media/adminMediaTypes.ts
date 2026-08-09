/**
 * A picked image, in the shape React Native's fetch accepts as a multipart
 * file part: { uri, name, type } appended to FormData.
 */
export type AdminPickedImage = {
  uri: string;
  name: string;
  type: string;
};

/**
 * Append a picked image to FormData as a file part.
 *
 * RN's FormData accepts { uri, name, type } where the DOM wants a Blob. The
 * cast is confined here so every screen appends files the same way and the
 * one platform-specific trick has one home.
 */
export function appendImagePart(
  form: FormData,
  field: string,
  image: AdminPickedImage,
): void {
  form.append(field, {
    uri: image.uri,
    name: image.name,
    type: image.type,
  } as unknown as Blob);
}
