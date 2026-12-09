# third_party

Copies of plugins that need a change before they build here.

- `flutter_inappwebview_android` — release 1.1.3 from pub.dev, unchanged except
  `android/build.gradle`: `proguard-android.txt` → `proguard-android-optimize.txt`
  (Android Gradle Plugin 9 refuses the old file). Used through
  `dependency_overrides` in `../pubspec.yaml`. Remove both once a stable
  release of the plugin builds with AGP 9.
