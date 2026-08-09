import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { ProfileScreen } from "@admin/screens/ProfileScreen";

export default function ProfileRoute() {
  const { state, signOut } = useSharedAdminSession();
  return <ProfileScreen onSignOut={() => void signOut()} state={state} />;
}
