# Decisions

The reasons behind the checks and the fixtures. [README.md](../README.md) says how
to run them.

**Yarn installs, but yarn does not get to decide whether a tree is valid.**
Yarn classic reports peer conflicts as warnings and exits 0. Given react-native
0.81.5 and `react-native-reanimated@>=4.0.0` it installs Reanimated 4.6.0 —
which requires react-native 0.83 - 0.87 — prints

    warning " > react-native-reanimated@4.6.0" has incorrect peer dependency "react-native@0.83 - 0.87".

buried in unrelated `@babel/core` noise, and exits **0**. npm rejects the same
tree outright with `ERESOLVE`. So a green `yarn install` proves nothing, and
`scripts/check-peers.mjs` makes the assertion instead: it reads the installed
tree and validates every peer range directly. That is ground truth, it is
installer-agnostic, and it reports which package wanted what instead of an
opaque resolver dump.

**A suppressed peer stays visible.** `peer-exceptions.json` holds unmet peers
that are known not to break a cell, and every entry must carry the evidence that
justified it. An exception excuses only a missing peer, never one of the wrong
version, and only in the fixtures that its `seen` lists: the evidence is about
those. Suppressed peers are printed on each run rather than hidden, and an
exception that matches nothing in such a fixture prints as stale. The first
entry is
`react-native-worklets` -> `@react-native/metro-config`: worklets 0.10.1 added
that peer without marking it optional, and Expo apps use `@expo/metro-config`
instead, so it is legitimately absent. SDK 57 (worklets 0.10.1), SDK 58
(worklets 0.13.0) and SDK 59 (worklets 0.14.1) all bundle green without it.

**A nested copy is checked too.** Yarn puts a second version of a package under
the package that needs it. `check-peers.mjs` reads those folders, and resolves
each peer as Node does, from the folder of the package up to the fixture. It
used to read the top folder only, so a conflict in a nested copy passed.

**A pinned fixture cannot catch a bad peer *range*, so `check:range` does it
statically.** Every fixture pins one internally consistent SDK, so an
open-ended range like `react-native-reanimated >=4.0.0` is satisfied by it and
the cell goes green. The published `ERESOLVE` bug only appears when a consumer
pins an old runtime and lets the other peers float to their newest match.

That needs no install to detect. For each peer we declare, take the newest
version our own range admits, read *its* peers, and compare them against what we
declare for the same package. Where it is stricter than we are, we over-promise.
`newestSatisfying` caps at the `latest` dist-tag on purpose: npm carries
untagged placeholders — `react-native@1000.0.0` is real and satisfies
`>=0.81.0` — which would otherwise dominate every comparison.

**A range that can't be checked fails.** The check used to read each npm
error as "no peers", so a registry that was down, a version that doesn't
exist, or a wrong tarball path printed "OK" and exited 0. Now each of them
prints "NOT CHECKED" with the reason and exits 1, and so does a peer whose
range admits no stable version. One part of a union can be ahead of `latest`,
such as the runtime of a beta SDK. That part prints "unchecked", and the
other parts decide the result.

**A range for more than one SDK is a union, and `check:range` reads each
part.** Each Reanimated minor takes one Worklets minor, so no single range
covers two SDKs: Reanimated `>=4.7.0 <4.9.0` with Worklets `>=0.13.0 <0.15.0`
fails, because Reanimated 4.8 rejects the floor 0.13.0. Write one `~` part for
each SDK: Reanimated `~4.7.0 || ~4.8.0`, Worklets `~0.13.0 || ~0.14.0`, React
Native `~0.88.0 || ~0.89.0`. The check takes the newest version of each part.
That version must accept the floor of one part of the other range, and the
floor of each part needs one version that accepts it. On 2026-12-17 the union
ranges of `inertia` core, `impulse` and `game-engine` passed from a local
folder, the wide range failed, and `inertia` `0.0.10` failed as before. A
package that takes one of our own packages as a peer (`components` takes
`inertia`) passes only after that package is on npm with the new part, so
release in that order.

**A peer on a package of the same release comes from its tarball.**
`components` takes `@rootnative/core ~<version>`. Before a release, npm has
only the old `core`, with the old ranges, so the audit of a `components`
candidate with a new part failed on `core`, though both ship together.
`check-range.mjs` takes `--sibling <tarball>`: when the peer range admits the
version of that tarball, the check reads its peers in place of the newest
version on npm. The `range` job passes each other tarball of the artifact as
a sibling. On 2026-12-17, `components` and `icons` with union ranges failed
with no sibling and passed with the `core` folder as a sibling.
`run-cell.sh` passes each extra tarball as a sibling too. With it, the
`components`, `core` and `icons` candidates of `ui` passed each assertion on
`sdk-58`, `sdk-59` and `rn-cli-0.88` on 2026-12-17, and `support.json`
claims `sdk-59` for the three.

**A library with more than one release line lists `lines` in
`support.json`.** A release branch supports other runtimes than `main`, so
one `fixtures` list isn't enough. `lines` is a list, oldest first:
`[{ "versions": "0.1.", "fixtures": [...] }, { "versions": "0.2.",
"fixtures": [...] }]`. `versions` is the start of each version of the line:
the job that builds the matrix installs nothing, so `matrix.mjs` can't import
`semver` (the first run with that import failed, `inertia` run 50042472566). `fixtures` then holds each cell that one of the lines claims. A
spec with a plain version runs the cells of its line. A dist-tag or a tarball
is the newest code, so it runs the cells of the last line, the line of `main`.
The workflow of a release branch names its cells in the `fixtures` input.
`matrix.mjs` now gives the `cells` output, each `{ fixture, spec }` pair, and
the `cell` job runs those pairs. Two libraries can claim different cells, and
the two axes alone would run a spec on a cell that its library doesn't claim.
No library lists `lines` yet (2026-12-17): the output of today's
`support.json` is the same 8 pairs as before. Since 2026-12-17, `inertia`, `components`, `core` and `icons` claim `sdk-59`
and `rn-cli-0.89`. The `rn-cli-0.89` claims waited for `@rootnative/web-metro`
0.2.3: version 0.2.2 declared `react-native >=0.88.0 <0.89.0`, so the peers
check of that fixture failed on its own runtime. Since 2026-12-18, `inertia`
claims `sdk-57` again, with a third part in each range. React needs a union
too, `~19.2.3 || >=19.3.0 <20.0.0`: one range from 19.2.3 promises React
19.2.3 with React Native 0.88, which needs React 19.3, and `check:range`
rejects it. The candidate of `inertia` `dbadd6b` passed each assertion on
`sdk-57` on a laptop. `components`, `core` and `icons` claim `sdk-57` too,
from the same day: their candidates of `ui` `99826f7` passed each assertion
on a laptop, with `@rootnative/inertia` 0.1.3, the first version that
accepts SDK 57.

**Two bundle assertions, because one export never touches `dist`.** Metro
follows the `react-native` export condition, and `inertia` points that at
`src`. A native bundle therefore compiles 58 files from `src/` and zero from
`dist/`. The web export takes the `import` condition instead and pulls 12
`dist/` chunks with zero `src/`. Only both together cover what ships.

**The lockfile is committed, and the drift run ignores it.**
`--frozen-lockfile` gives the PR gate a reproducible runtime, which is what you
want when testing your own change. But a frozen runtime can never observe the
ecosystem moving under you — and that is the failure that started this work,
when Reanimated narrowed its own peer range with no change on our side.

| Trigger      | Install                          | Catches                    |
| ------------ | -------------------------------- | -------------------------- |
| PR / release | `yarn install --frozen-lockfile` | our change breaking an SDK |
| Weekly       | `yarn install` (lockfile deleted)| upstream drift breaking us |

**`--no-bytecode` when bundling.** The assertion is that Metro resolves and
transforms the library. Hermes bytecode compilation tests Hermes instead, and
`hermesc` was observed hanging at 0% CPU for 19 minutes on macOS. Skipping it
also cuts the cell from minutes to about 25 seconds.

**`babel-preset-expo` needs an explicit devDependency.** It arrives nested under
`expo/node_modules`, but Babel resolves presets from the project root, so the
bundle fails with `Cannot find module 'babel-preset-expo'` without the pin.

**Each package picks its own resolution path, and that is the point.** Metro
follows the `react-native` export condition of the package under test:

| Package                  | Resolves to      |
| ------------------------ | ---------------- |
| `@rootnative/inertia`    | `src/index.ts`   |
| `@rootnative/components` | `dist/index.js`  |
| `@rootnative/core`       | `dist/index.mjs` |

So a fixture needs no per-library configuration, but a green `inertia` cell says
nothing about `dist` — `inertia` never loads it on native, and `dist` is exactly
where the alpha.10 worklet crash lived. A separate assertion has to cover the
built output.

**A React Native CLI fixture, because the libraries claim that host too.** The
install docs of `ui` and `inertia` tell an app with no Expo how to set up Babel,
and until 2026-11-26 no run checked that claim. `rn-cli-0.88` is the
`@react-native-community/template` 0.88.1 app, cut down to its runtime: React
Native 0.88.1, React 19.3.0 and CLI 20.2.0, plus the Reanimated and worklets
pins of `sdk-58`. So Expo is the one difference between the two cells. The
fixture has no `android/` and no `ios/` folder: `react-native bundle` needs
neither, and it doesn't run Hermes. Its Babel config adds
`react-native-worklets/plugin` by hand, as the docs tell a CLI app to do.

**Each fixture bundles iOS too.** The `bundle` cell is an Android bundle, so
Metro takes the `.android` files of each package and never compiles the `.ios`
files. React Native and Reanimated ship `.ios` files, and a library can add
one. The device workflows build an iOS app, but only when a person runs them.
Since 2026-12-06 each fixture also has a `bundle:ios` script, which runs in
each release gate and in the Monday drift run: `react-native bundle --platform
ios` in the CLI fixture, and `expo export --platform ios --no-bytecode` in an
Expo fixture. Neither needs an `ios/` folder, so both run on the Ubuntu
runner. A fixture with no `bundle:ios` script gets `n/a`.

**A module count is the `__d(` calls in the bundle file.** The count that
`expo export` prints depends on the Metro cache. On 2026-12-06, two iOS exports
of `core` `0.0.6` on `sdk-58` printed 1036 and then 919 modules, and two
Android exports printed 892 and 901. Each iOS bundle held 1036 `__d(` calls,
and each Android bundle 1034. So each count in `support.json` comes from the
bundle file, not from the log. `run-cell.sh` prints that count after each
bundle, and drops the count from the Expo log line.

**A CLI fixture bundles the web with `@rootnative/web-metro`.** Until
2026-11-28 a CLI app had no web target on Metro, and the cell skipped
`bundle:web`. `@rootnative/web-metro` `0.0.10` gives a CLI app a web platform
on its own Metro, with no Expo. So the fixture now uses the setup that the docs
of `@rootnative/web` give a CLI app: `withRootNative` around the Metro config,
an `index.web.js`, and `rootnative-web build` as `bundle:web`. On the web, the
helper loads the browser build of each library, as Expo does, so the CLI cell
covers the `dist/` of `inertia` too. The fixture pins `web-metro` and
`react-dom` as its web runtime, as `sdk-58` pins `react-native-web` and
`react-dom`. A fixture with no `bundle:web` script still gets `n/a`.

**A runtime candidate goes in through `resolutions`.** The `web-metro` tarball
depends on the exact version of `@rootnative/web`. Before the release bump,
that version is on npm. On 2026-11-28, `yarn add` of both tarballs put the npm
copy of `@rootnative/web` under `web-metro`, and `web-metro` loaded it in place
of the candidate. A gate on that tree passes on the old runtime.
`install-runtime.mjs` writes a `resolutions` entry for each package of the
artifact and runs `yarn install`. Then each dependency on the package takes the
tarball, each lockfile entry of it is a `file:` entry, and the `yarn add` of
`install-peers` keeps it. The fixture pins `web-metro` with a tilde, as
`sdk-58` pins `react-native-web`, so the Monday drift run takes each new
release.

**A runtime package that the fixture lists itself takes the tarball too.** On
2026-12-02, after the `web` `0.0.11` release bump, the candidate had a version
that the fixture's lockfile didn't have. `yarn install` gave the `resolutions`
entry its own lockfile entry, but kept the fixture's
`@rootnative/web-metro@~0.0.10` entry on npm `0.0.10`, and `node_modules` had
`0.0.10`. The lockfile check stopped each CLI cell (`web` Compat run
46906676582). So `install-runtime.mjs` also writes the tarball as the spec of
that dependency. It writes each `file:` path relative to the fixture, as yarn
stores a dependency's path, so the two specs give one lockfile entry.

**`check-no-expo` keeps a CLI fixture free of Expo.** `install-peers` adds each
required peer that is absent, so a library with an Expo peer gets Expo installed
into a CLI fixture. The peer check and the bundle can still pass.
`@rootnative/inertia-gradients` shows it: its `expo` peer brings `expo` and
`expo-modules-core`, and `check-peers` passes. `check-no-expo.mjs` fails when a
fixture that isn't an Expo app has `expo` or `expo-modules-core` in its tree,
and it names the package that asked for it. It reads "Expo app" from the `expo`
key in `app.json`, not from `package.json`. `yarn add` writes each added peer
into `package.json`, `expo` too, so a rule there would skip the exact case it
must catch.

**No fixture for an Expo bare app.** A bare app keeps its own `android/` and
`ios/` folders, but its JavaScript bundles through `expo export`, the same as a
managed app. The bundle of the Expo fixture covers it.
