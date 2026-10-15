import { useMemo } from "react";
import { View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { GUIDE } from "@mobile/design/guide/guideTokens";
import { Gift } from "@mobile/theme/icons";

import { inviteQrModules, inviteQrPath } from "./inviteGuideModel";

const QR_SIDE = 184;
const QR_PAD = 12;
const LOGO = 40;

/**
 * The invite link as a QR (drawn after Crypto.com's share sheet): 184 code in
 * a 12-padded white box with a Line edge and 16 corners, the gift on Green
 * text in the middle with a 4 white ring.
 */
export function InviteQr({ label, url }: { label: string; url: string }) {
  const { path, size } = useMemo(() => {
    const qr = inviteQrModules(url);
    return { path: inviteQrPath(qr), size: qr.size };
  }, [url]);
  const logoAt = QR_PAD + QR_SIDE / 2 - LOGO / 2;
  return (
    <View
      accessibilityLabel={label}
      accessibilityRole="image"
      style={{ alignSelf: "center", backgroundColor: GUIDE.white, borderColor: GUIDE.line, borderRadius: 16, borderWidth: 1, padding: QR_PAD }}
    >
      <Svg height={QR_SIDE} viewBox={`0 0 ${size} ${size}`} width={QR_SIDE}>
        <Path d={path} fill={GUIDE.ink} />
      </Svg>
      <View
        style={{
          alignItems: "center",
          backgroundColor: GUIDE.greenText,
          borderColor: GUIDE.white,
          borderRadius: 10,
          borderWidth: 4,
          height: LOGO,
          justifyContent: "center",
          left: logoAt,
          position: "absolute",
          top: logoAt,
          width: LOGO,
        }}
      >
        <Gift color={GUIDE.white} size={18} />
      </View>
    </View>
  );
}
