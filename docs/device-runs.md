# Device runs

Two workflows start a real app with no Expo: `device-ios.yml` and
`device-android.yml`. You run them by hand.

**One device run backs the CLI cell.** A cell proves that Metro resolves and
transforms a package. It doesn't prove that an app starts. On 2026-11-27 an
app from `@react-native-community/template` 0.88.1, with no Expo, ran the
published `components`, `core` and `icons` `0.0.4` and `inertia` `0.0.30` as a
release build on an Android 16 emulator (x86_64). The app started with no JS
error. The theme, the MaterialDesignIcons glyphs of `mdiResolver` with no
`expo-font`, the animations, touch on `Switch`, `Chip` and `Slider`, a `Dialog`
in `PortalHost`, and the `react-native-svg` components all worked. The run had
one screen with 13 components, and no CI job repeats it.

**iOS has a workflow for the same run.** `device-ios.yml` makes the same app on
a `macos-26` runner, from `device/App.tsx`. It adds the icon font to
`Info.plist` with `rnvi-update-plist`, installs the pods, builds a Release app
for the simulator, starts it and uploads screenshots. Run it by hand; a person
reads the screenshots. Run 46019944660 (2026-11-27, iPhone 17 Pro, iOS 26.5)
passed with the same packages: the app started with no JS error, the glyphs
drew, and the indeterminate indicators moved between two frames. That run
had no touch step. The workflow now runs `device/touch.yaml` with Maestro: taps
on a switch, a chip and the dialog, and a drag on the slider. Run 46024636173
(2026-11-27) passed each step of the flow: the switch changed the state, the
drag moved the slider from 0.30 to 0.50 or more, and the dialog opened and
closed.

**The device app shows each demo screen of the `ui` example app.** That app
has one screen for each component. `scripts/device-catalog.mjs` copies the
screens from the `ui` tag of the installed version into the device app, and
writes a Maestro flow that opens each one and takes a screenshot. The host in
`device/App.tsx` puts an error boundary around each screen and lists the
errors on its last screen, so one bad screen doesn't hide the screens after
it. An app with no Expo can't install two imports of those screens:
`expo-router` gets a stand-in from `device/stubs`, and the source of
`@rootnative/utils`, which isn't on npm, is copied from the tag. Run
46036490404 (2026-11-27) opened 39 demo screens of `v0.0.4` and the touch
screen: none threw, and each screenshot showed the components with their
glyphs. The flow shows the top of each screen. It doesn't scroll, and it
doesn't open the dialogs, sheets and menus of the demos.

**Android has the same run as a workflow.** `device-android.yml` builds a
release APK of the same app on an Ubuntu runner and runs the same flows on
an emulator (API 36, x86_64). `scripts/device-app.sh` makes the app for the two
workflows, so they can't drift apart. Android needs no font step: autolinking
copies the icon font into the APK, and the workflow checks that it is there.
Run 46049765792 (2026-11-27) passed: the touch flow, and 39 demo screens of
`v0.0.4` with no error. The emulator uses the AOSP image with no Google
services, 4 cores and 4 GB of RAM, and the flow script hides the "not
responding" dialogs of Android before it starts. Two runs failed without
that: a weak emulator went offline in the middle of a flow, and a dialog of
the launcher covered the app after the first boot.

The last step of the workflow removes the `UIAppFonts` entry from the built
app and starts it again: each icon then draws as a `?` in a box, so an iOS app
with no Expo needs the `Info.plist` step.
