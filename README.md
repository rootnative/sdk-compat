# sdk-compat

Compatibility matrix for the `@rootnative/*` libraries.

It answers one question: **which Expo SDKs and which React Native CLI versions
does a given release actually work on?** Each fixture is a minimal app pinned to
one runtime: an Expo app for each Expo SDK, and a React Native CLI app with no
Expo for each React Native band. CI installs a candidate build of a library into
every fixture, checks the resulting tree, and bundles it. A cell that fails is a
runtime the library does not support, whatever its peer range claims.

## Why this is a separate repository

`inertia` and `ui` both need the matrix, so keeping it here means one
implementation instead of two. The fixtures also have to stay isolated from each
other — every fixture owns its lockfile and resolves its own runtime.

## Layout

    .github/workflows/compat.yml
    fixtures/sdk-57/         Expo 57 · RN 0.86 · Reanimated 4.5 · worklets 0.10
    fixtures/sdk-58/         Expo 58 · RN 0.88 · Reanimated 4.7 · worklets 0.13
    fixtures/sdk-59/         Expo 59 · RN 0.89 · Reanimated 4.8 · worklets 0.14
    fixtures/rn-cli-0.88/    RN CLI 20.2 · RN 0.88 · Reanimated 4.7 · worklets 0.13 · web-metro 0.0.10, no Expo
    fixtures/rn-cli-0.89/    RN CLI 21.1 · RN 0.89 · Reanimated 4.8 · worklets 0.14 · web-metro 0.2.3, no Expo
    scripts/check-peers.mjs  is the installed tree valid?
    scripts/check-no-expo.mjs  does a fixture with no Expo stay without it?
    scripts/check-range.mjs  does the declared range promise the impossible?
    scripts/matrix.mjs       fixtures x specs, for CI
    scripts/run-cell.sh      run one cell locally, same order as CI
    scripts/install-runtime.mjs  a runtime candidate in place of a fixture pin
    peer-exceptions.json     suppressions, each with its evidence
    support.json             what the matrix has actually proven
    docs/decisions.md        why each check and fixture exists
    docs/device-runs.md      the workflows that start a real app

## Running one cell

    yarn install                                  # once, at the repo root
    cd fixtures/sdk-57
    yarn install --frozen-lockfile                # the pinned SDK runtime
    yarn add @rootnative/inertia@0.0.12           # the candidate
    cd ../.. && yarn check:peers fixtures/sdk-57  # assertion 1
    yarn check:no-expo fixtures/sdk-57            # assertion 2, skips an Expo app
    cd fixtures/sdk-57 && yarn bundle             # assertion 3

A fixture pins the **runtime** (an Expo SDK, or a React Native version) and
nothing else. The library under test is
never a fixture dependency — the runner installs it on top, so one fixture
serves every library and every candidate version. `yarn add` writes the
candidate into `package.json` and `yarn.lock`; that is fine in an ephemeral CI
checkout, but those two files must stay runtime-only in git.

## CI

`compat.yml` is a reusable workflow with three ways in.

**`workflow_call`** — `inertia` and `ui` call it from their own CI, so the
matrix is implemented once. Passing `tarball-artifact` makes it a gate that runs
*before* publishing:

```yaml
jobs:
  pack:
    runs-on: ubuntu-latest
    steps:
      # ... build, then `npm pack` into ./pack
      - uses: actions/upload-artifact@<sha>
        with:
          name: candidate
          path: pack/*.tgz

  compat:
    needs: pack
    uses: rootnative/sdk-compat/.github/workflows/compat.yml@main
    with:
      package: "@rootnative/inertia"
      tarball-artifact: candidate
```

The artifact can hold more than one tarball. The cell installs all of them,
and the range audit reads the one of `package`. Put the packages that release
together in one artifact: `ui` packs `core` beside `components`. Without it,
`install-peers` takes `core` from the registry, where the last release can
declare the previous SDK band.

**A runtime candidate.** `web` gates `@rootnative/web-metro` with the same
workflow. Its artifact holds the tarballs of `@rootnative/web` and
`@rootnative/web-metro`, and it calls the workflow once for each library:

```yaml
  compat:
    needs: pack
    strategy:
      fail-fast: false
      matrix:
        package: ["@rootnative/inertia", "@rootnative/components", "@rootnative/core", "@rootnative/icons"]
    uses: rootnative/sdk-compat/.github/workflows/compat.yml@main
    with:
      package: ${{ matrix.package }}
      runtime-artifact: candidate-web
      fixtures: rn-cli-0.88
      enforce-range: false
```

Each tarball of `runtime-artifact` replaces a package that the fixture pins,
and the library at `latest` runs on it. The cell fails when the fixture
doesn't have that package. `fixtures` keeps only the cells it names, and it
fails when it names a fixture that the library doesn't claim. The range of the
library isn't what `web` changes, so `web` doesn't enforce it.

**`schedule`** — Mondays 06:00 UTC, and the reason this repository exists.
Nothing in our repositories changes, yet the answer does. It resolves fresh,
with fixture lockfiles deleted, across every library in `support.json`.

**`workflow_dispatch`** — one package, by hand.

Jobs: `prepare` builds the matrix from the cells each library claims in
`support.json`, so adding a fixture needs no workflow edit — add the directory
and claim it. `range` audits the declared range once per package; `cell` runs
the four tree assertions per fixture, with `fail-fast: false` because the shape
of the failure across fixtures is the result.

A library that claims no `fixtures` is an error, not a fallback to every
directory on disk. The fallback used to re-run an SDK a library had dropped and
report that documented boundary as a red build — the opposite of what the
`fixtures` list is for. Claiming a fixture that has no directory is an error
too, because it would silently shrink the matrix and read as a pass.

## Results

[support.json](support.json) holds the results. For each library:

- `fixtures` lists the cells that the library claims. CI runs only those.
- `verified` holds the result of each version that ran, passed or failed.

Each `cell` job uploads a `compat-result-*` artifact. After a green run, copy
its record into `support.json`. Don't write a result from memory.

A cell proves that Metro resolves and transforms a package. It doesn't prove
that an app starts. [Device runs](docs/device-runs.md) describes the two
workflows that start a real app.

## Decisions

[docs/decisions.md](docs/decisions.md) gives the reason behind each check and
each fixture. Read it before you change one.
