import { useLocalSearchParams } from "expo-router";

import { WithdrawDetailScreen } from "@admin/screens/WithdrawDetailScreen";

export default function Route() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <WithdrawDetailScreen userId={id ?? ""} />;
}
