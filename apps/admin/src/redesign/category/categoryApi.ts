import client from "@/lib/axios/client";
import type { ResCategoryList } from "@/types/category";

export async function listCategories(search = ""): Promise<ResCategoryList[]> {
  const path = search.trim()
    ? `/offer/admin/category/list?search=${encodeURIComponent(search.trim())}`
    : `/offer/admin/category/list`;
  const { data } = await client.get<ResCategoryList[]>(path);
  return Array.isArray(data) ? data : [];
}

export async function createCategory(name: string): Promise<ResCategoryList> {
  const { data } = await client.post<ResCategoryList>(
    "/admin/create-category",
    {
      name: name.trim(),
    },
  );
  return data;
}

export type UpdateCategoryInput = {
  id: string;
  name?: string;
  banner?: File | null;
  image?: File | null;
};

export async function updateCategory(
  input: UpdateCategoryInput,
): Promise<unknown> {
  const form = new FormData();
  if (input.name !== undefined) {
    form.append("name", input.name.trim());
  }
  if (input.banner) form.append("banner", input.banner);
  if (input.image) form.append("image", input.image);
  const { data } = await client.patch(
    `/admin/update-category/${encodeURIComponent(input.id)}`,
    form,
    { headers: { "Content-Type": "multipart/form-data" } },
  );
  return data;
}
