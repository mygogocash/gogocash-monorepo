// React Native autolinking overrides for this app. expo-modules-autolinking
// evaluates this file in its react-native-config command, which Gradle runs
// while it configures every Android build (EAS cloud and `eas build --local`
// on Depot alike), so EAS_BUILD_PROFILE is the build's profile.
//
// The Mobile Wallet Adapter native module is only used by the Solana withdraw
// flow, which resolveSolanaWalletMode enables only on the dappstore-devnet
// channel or a __DEV__ client. Play builds must not carry it (#3125). Android
// therefore links it only for the dappstore-devnet and development profiles,
// and for local builds that have no EAS profile (a Play-signed build always
// goes through EAS with one). Every other profile leaves it out, including
// production-dappstore, which lists with Solana off and cannot enable the
// devnet-only flow; a profile that turns Solana on must be added here. iOS
// never links it (package.json expo.autolinking.ios.exclude).

const MOBILE_WALLET_ADAPTER = "@solana-mobile/mobile-wallet-adapter-protocol";
const MOBILE_WALLET_ADAPTER_PROFILES = ["development", "dappstore-devnet"];

const buildProfile = process.env.EAS_BUILD_PROFILE;
const linksMobileWalletAdapter =
  !buildProfile || MOBILE_WALLET_ADAPTER_PROFILES.includes(buildProfile);

module.exports = {
  dependencies: linksMobileWalletAdapter
    ? {}
    : { [MOBILE_WALLET_ADAPTER]: { platforms: { android: null } } },
};
