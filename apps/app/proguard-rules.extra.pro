# Appended by expo-build-properties extraProguardRules onto
# android/app/proguard-rules.pro at prebuild. Expo's template already keeps
# reanimated + turbomodule and uses proguard-android-optimize.txt.
#
# Do not add -dontobfuscate or `-keep class ** { *; }` — Play's obfuscation
# score is why minify is on (production 1.0.5 was 2%, floor is 25%).

# Hermes — common R8 crash when unicode/jni classes are stripped.
-keep class com.facebook.hermes.unicode.** { *; }
-keep class com.facebook.jni.** { *; }

# GoGoCash native modules. Manifest components are R8 entry points, but the
# JS bridge still reflects into these packages.
-keep class co.gogocash.gototrack.** { *; }
-keep class co.gogocash.facebook.** { *; }
-keep class co.gogocash.integrity.** { *; }
-keep class co.gogocash.securewindow.** { *; }

# Solana Mobile Wallet Adapter (#2996). Android links it only into the
# dappstore-devnet and dev builds (react-native.config.js, #3125), so these
# rules match nothing in a Play build. The library ships no consumer rules,
# and its React Native module and JSON-RPC client are reached through the
# bridge; keep both until a minified build has signed against a wallet.
-keep class com.solanamobile.mobilewalletadapter.reactnative.** { *; }
-keep class com.solana.mobilewalletadapter.** { *; }
