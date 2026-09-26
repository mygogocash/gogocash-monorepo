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
