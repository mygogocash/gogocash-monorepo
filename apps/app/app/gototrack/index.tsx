import { gototrackDetector } from "@mobile/gototrack/detectorInstance";
import { GoGoTrackGuideScreen } from "@mobile/screens/guide/gototrack/GoGoTrackGuideScreen";

export default function GoGoTrackRoute() {
  return <GoGoTrackGuideScreen detector={gototrackDetector} />;
}
