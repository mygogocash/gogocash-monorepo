import * as ImagePicker from "expo-image-picker";

import { QuestCampaignScreen } from "@admin/screens/QuestCampaignScreen";

export default function Route() {
  return <QuestCampaignScreen picker={ImagePicker} />;
}
