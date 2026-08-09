import * as ImagePicker from "expo-image-picker";
import { useLocalSearchParams } from "expo-router";

import { QuestCampaignScreen } from "@admin/screens/QuestCampaignScreen";

export default function Route() {
  const { questId } = useLocalSearchParams<{ questId: string }>();
  return <QuestCampaignScreen picker={ImagePicker} questId={questId ?? ""} />;
}
