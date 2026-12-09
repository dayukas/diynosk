# Project Rules

## Keep Android TV Wrapper (`android-tv/`) in Sync

Whenever any new feature, TV Mode enhancement, navigation/Back-button behavior, fullscreen player change, or new sign-in/domain is added to the main DIYNOSK web app, keep `android-tv/` in sync:

- Web UI changes on `https://diynosk.ds-yukas.workers.dev/` load automatically inside the `android-tv` WebView, so never break or remove `android-tv/` or `.github/workflows/build-tv-apk.yml`.
- Whenever a new feature requires native Android TV support (such as remote D-pad/Back handling, fullscreen playback, new allowed domains, or app permissions), automatically update the matching files inside `android-tv/` as well.
