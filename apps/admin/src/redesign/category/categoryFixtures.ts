import type { ResCategoryList } from "@/types/category";

export const FIXTURE_WITH_BANNER: ResCategoryList = {
  _id: "cat-fashion",
  name: "Fashion",
  image: "/media/category/fashion.png",
  banner: "/media/category/fashion-banner.png",
  icon_key: "fashion",
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
};

export const FIXTURE_NO_BANNER: ResCategoryList = {
  _id: "cat-food",
  name: "Food",
  image: "/media/category/food.png",
  banner: "",
  icon_key: "food",
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
};

export const FIXTURE_LIST: ResCategoryList[] = [
  FIXTURE_WITH_BANNER,
  FIXTURE_NO_BANNER,
];

export const FIXTURE_COULD_NOT_LOAD = "The categories request failed";
