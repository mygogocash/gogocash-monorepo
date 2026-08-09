import * as ImagePicker from "expo-image-picker";

import { BrandCreateScreen } from "@admin/screens/BrandCreateScreen";

export default function Route() {
  return <BrandCreateScreen picker={ImagePicker} />;
}
