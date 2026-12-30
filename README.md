# Remotion Frame Parity (FrameProof)

**[▶ Watch the short video walkthrough (MP4)](https://github.com/gamail767yo-a11y/remotion-frame-parity/releases/download/v0.2.0/remotion-frame-parity-studio.mp4)**

**Check that a Remotion preview and export agree on the frames you care about.**

Remotion Frame Parity captures selected frames in a real [Remotion Player](https://www.remotion.dev/docs/player/player), renders those same frames through Remotion's still exporter, and shows visual differences side by side. It matches the composition size, frame, and input props between the two paths. A mismatch can catch environment-dependent styling or rendering logic before you export a full video.

[**View the synthetic report online — no installation**](https://gamail767yo-a11y.github.io/remotion-frame-parity/).

**[Download v0.3.0 (Node.js 22+)](https://github.com/gamail767yo-a11y/remotion-frame-parity/releases/tag/v0.3.0)** · Prepacked CLI and source ZIP with SHA-256 checksums. Download the CLI archive and verify it against `SHA256SUMS` (which also lists the source ZIP). In an existing disposable npm project, run `npm install /path/to/remotion-frame-parity-0.3.0.tgz`, then `npx --no-install remotion-frame-parity --version`. This installs the published GitHub archive, not an npm registry release; npm may fetch dependencies.

**See a real comparison of synthetic frames, without installing anything.** The example below uses Remotion's explicit **web** renderer, not server export. The red channel of a 16×12 patch changes from 80 to 83 at frame 8.

| Same captured frames | Changed-area gate only | With max channel delta 2 |
| --- | --- | --- |
| Pixelmatch changed pixels | 0 | 0 |
| Exact RGBA differing pixels / max channel delta | 192 / 3 | 192 / 3 |
| CLI exit | 0 (match) | 1 (mismatch) |

<img src="proof/subtle-info/8-exact-zoom.png" alt="Measured synthetic crop: preview at left, export in center, amplified channel difference at right" width="492">

*Actual captured diagnostic crop; difference visualization is amplified ×32, not the source rendering.*

[Full desktop report screenshot](proof/zoom-desktop.png) • [Mobile report screenshot](proof/zoom-mobile.png) • [Recorded JSON](proof/subtle-strict/report.json) • [Verification](VERIFICATION.md)

**No-install demo:** [Download the source ZIP](https://github.com/gamail767yo-a11y/remotion-frame-parity/archive/refs/heads/main.zip), unzip it, and open `proof/index.html` in your browser. Select either gate and expand the exact difference at frame 8. The reports are bundled, offline synthetic captures; they don't rerender a composition. The included server-no-verdict report records an older host limitation, not a successful comparison.

**Checked quickstart:** [GitHub Actions](https://github.com/gamail767yo-a11y/remotion-frame-parity/actions/runs/51009606603) passed the 134 unit tests, 3 web and 2 server-render integration tests, and both documented demos on Ubuntu. This does not establish Safari, macOS or full-video parity.

Some checked-in paths and console messages retain the original working name **FrameProof**; the product and command name are **Remotion Frame Parity** and `remotion-frame-parity`.

[Worked example: The changed-pixel count was zero. Frame 8 still differed.](docs/field-note.md)

## Install a locally packed CLI (Node.js 22+)

In the current development checkout (unreleased 0.4.0 preparation), run `npm ci`, then `npm pack`. This builds the CLI and writes `remotion-frame-parity-0.4.0.tgz`. The published stable archive remains v0.3.0, linked above. In a **different disposable npm project**, run:

```sh
npm install /absolute/path/to/remotion-frame-parity-0.4.0.tgz
npx --no-install remotion-frame-parity --version  # 0.4.0, local build only
```

For a local composition, run `npx --no-install remotion-frame-parity project.json --out ./new-report`. Browser capture needs compatible Chromium; set `FRAMEPROOF_CHROMIUM` to its absolute executable path, or follow the browser setup below. Web capture and canonical server export are distinct. These steps do not rely on a public npm release.

## Try the two demos

Install **Node.js 22+** and npm. From an extracted source archive or checkout:

```sh
npm ci
npm run build
npm run browser:install
```

Browser installation uses the Chrome Headless Shell selected by the pinned Remotion renderer. On Ubuntu or Debian, if browser system libraries are missing, run `npx --no-install playwright install-deps chromium` before the install. That command installs system libraries, not a second browser. FrameProof runs locally and the built-in examples require no account, API key, or external assets. To supply a compatible local Chromium executable for both capture paths, set `FRAMEPROOF_CHROMIUM` to its absolute path.

```sh
npm run demo             # deliberately mismatching, exit 1
npm run demo -- --fixed  # matching, exit 0
```

The matching example should exit **0**. The drift example should exit **1**: frame 0 agrees, but later export frames recolor a panel and remove a small badge. Open `report.html` in each printed report directory. To choose the destination, add `-- --out ./drift-report` for the failing demo or `-- --fixed --out ./match-report` for the passing demo. The report directory must not already exist. These source commands do not depend on a package published to npm.

## Already have two captured PNGs? Compare them without a browser

If you have a Player screenshot and the corresponding exported PNG (for example,
from a visual bug report), you do not need to run the composition again just to
inspect a small difference. The development checkout includes a standalone
pair diagnostic; install the pinned packages and build once with `npm ci` and
`npm run build`. It does **not** install or launch a browser, execute a Remotion
project, contact a server or know how the supplied files were produced.

If you locally pack and install the unreleased development build as shown above,
the same diagnostic is available as an installed command (no browser setup):

```sh
npx --no-install remotion-frame-parity-pair preview.png export.png --out ./pair-report --max-channel-delta 2
```

The command accepts the same local PNGs, flags and exit codes as the source script.

Reproduce the published synthetic three-channel-level witness from its actual
captured PNGs, using a fresh output directory for each command:

```sh
node scripts/compare-pair.mjs proof/subtle-strict/8-preview.png proof/subtle-strict/8-export.png --out ./pair-info
node scripts/compare-pair.mjs proof/subtle-strict/8-preview.png proof/subtle-strict/8-export.png --out ./pair-strict --max-channel-delta 2
```

The first comparison exits **0** under the changed-area gate. The second exits
**1** under the additional channel gate. Both report zero Pixelmatch changed
pixels, 192 exactly different decoded RGBA pixels and maximum channel delta 3.
Open `diff.png` and, when exact differences exist, `exact-zoom.png` (amplified
diagnostic, not source color); `pair.json` contains numeric evidence, bounds,
peak and `capture_performed: false`, not source filenames. There is no frame
number claim: the operator supplies the two matching-frame captures.

Replace the two paths with regular local PNGs of the same dimensions; choose
tolerance with `--threshold`, `--max-changed-ratio` and optionally
`--max-channel-delta`. Defaults match the main CLI's changed-area gate;
the channel ceiling is independent. Different dimensions, invalid input or
existing output path exit 2 with no verdict. No resizing, image alignment,
or renderer identity is inferred. The pair command writes a separate
`pair.json`, not a canonical frame receipt accepted by the JUnit converter.
The generated PNGs contain derived pixel information and may reveal private
composition content; review them before sharing. Neither input is modified or
copied into the output directory. Neither the script nor the installed pair command is included
in the published v0.3.0 archive. The locally packed 0.4.0 development build adds
the installed command; there is no new published release yet.

## Check your Remotion project

Create a JSON manifest beside the source paths it describes:

```json
{
  "schema_version": 1,
  "entry": "./root.tsx",
  "preview_entry": "./ProofCard.tsx",
  "composition_id": "MatchingCard",
  "frames": [0, 12, 23]
}
```

- **`entry`** is the Remotion registration file that calls `registerRoot`. Both entry paths are relative to the manifest and must resolve inside its directory.
- **`preview_entry`** default-exports the component registered for this composition (or an equivalent re-export). It is mounted inside FrameProof's Player harness, not your app or Studio.
- **`composition_id`** names the registered composition.
- **`frames`** lists 1–48 unique zero-based frame indexes within the composition. Pick points at which content is likely to change, such as a title appearing or a transition ending.
- Optional **`input_props`** supplies a JSON object. Use the same props, fonts, assets, and environment you want to verify. The Player receives the effective props from Remotion composition selection, including registered defaults.
- Optional **`tolerance`** has two fields between 0 and 1: `threshold` is Pixelmatch's color-difference threshold (default 0.1); `max_changed_ratio` is the allowed changed pixel fraction (default 0). The ratio is not a percentage: 0.01 allows 1%. A lower threshold catches subtler pixel differences.
- Optional **`timeout_ms`** sets the deadline for rendering operations (500–120,000 ms; default 15,000 ms). If a run cannot compare the requested frames, it reports an error rather than a pass.

```sh
node dist/src/cli.js ./project.frameproof.json --out ./frameproof-report
```

If omitted, `--out` defaults to `./frame-parity-report`.

### Check that a real local image made it into both renders

For a small PNG, import the file with the component instead of relying on your app's public asset server:

```tsx
import {Img} from 'remotion';
import tile from './public/tile.png';

export default function Tile() {
  return <Img alt="" src={tile} width={16} height={16} />;
}
```

This is a bundled import, **not** support for arbitrary `staticFile()` URLs. Keep the import relative to the component. The local test generates a red 2×2 tile, compares a selected frame from Player and export, and checks the actual color in **both** PNGs. Moving only the export tile produces exit 1; removing the imported file produces exit 2 (no verdict), not a blank successful comparison. Run `npm run test:integration` after building and installing the documented browser. No asset server, font pack, or new package is needed.

### Check dynamic composition metadata before accepting sampled frames

When a composition uses [`calculateMetadata()`](https://www.remotion.dev/docs/dynamic-metadata),
its registered dimensions, duration and default props are not necessarily the
values the renderer will use. The canonical path calls
[`selectComposition()`](https://www.remotion.dev/docs/renderer/select-composition)
before mounting the Player, and passes the resolved dimensions, duration, fps
and effective JSON props to the Player.

The source checkout includes a small local fixture without external assets.
It deliberately changes a 32 × 24, 30 fps, twelve-frame registration to a
64 × 40, 24 fps, seven-frame composition. An input palette and a registered
default palette are converted to visible marker colors. Frame 6 is the last
valid frame; the marker at the corner turns a different color on that frame.
An alternate fixture moves a marker only in the canonical export on frame 6.

After the usual source build and browser setup, run each into its own new directory:

```sh
node dist/src/cli.js examples/dynamic-metadata/matching.json --backend server --out ./dynamic-match
node dist/src/cli.js examples/dynamic-metadata/drift.json --backend server --out ./dynamic-drift
node dist/src/cli.js examples/dynamic-metadata/invalid.json --backend server --out ./dynamic-invalid
```

Expected exit codes are 0, 1, and 2 respectively. The invalid fixture requests
frame 7, which was valid under the static duration but is outside the selected
duration. It must produce no frame verdict. The integration test checks actual
PNG dimensions and color samples in both lanes, not just equal-looking blank
PNGs or a successful exit. Reproduce it with
`node --test dist/tests/dynamic-metadata.integration.test.js` or the full
`npm run test:integration`. This is a canonical server-renderer fixture only;
the separate `--backend web` path does not resolve `calculateMetadata()`
and instead needs explicit `web_metadata` and supplied props.

## Compare the separate browser export

The default backend (`server`) uses Remotion's Node renderer. Explicit `--backend web` instead compares the Player with `renderStillOnWeb()`, using the same Chromium executable. It is **not** a fallback, or a test of the Node renderer. Its manifest needs `web_metadata` with `width`, `height`, `fps` and `duration_in_frames`; it uses the supplied `input_props` rather than running the registered composition's `calculateMetadata`.

```sh
node dist/src/cli.js examples/basic/web-matching.json --backend web --out ./web-match-report
node dist/src/cli.js examples/basic/web-drift.json --backend web --out ./web-drift-report
```

The first command exits 0; the second exits 1. In the verified run, frames 12 and 23 changed about 15.02% while frame 0 matched. The matching example allows up to 0.1% changed pixels at a Pixelmatch threshold of 0.1 to account for edges rasterized differently by the two browser paths. The browser and server fixtures have separate tolerances. See [verification](VERIFICATION.md) for the measured run and the cloud's separate server-mode limitation. At archive extraction, `proof/index.html` opens the observed reports without running anything.

## What the results mean

| Exit | Meaning |
| --- | --- |
| `0` | Every sampled preview/export pair met the configured tolerance. |
| `1` | At least one sampled frame exceeded the tolerance. |
| `2` | Invalid input, rendering/installation error, or another failure prevented a verdict. |

A completed comparison writes `report.html` and `report.json`, with the preview, export, and diff PNGs for each frame. If setup fails before the comparison can run or the renderer is terminated, reports may not exist. A missing report is never a pass. Review exports before sharing; they can contain private project assets or data that are visible in the composition.

### Optional CI JUnit receipt (development source checkout)

Convert an existing local report without launching a browser, loading a project,
or reading images. The standalone command is available in the development checkout;
it is not included in the published v0.3.0 archive.

```sh
node scripts/report-junit.mjs ./frame-parity-report/report.json --out ./parity.xml
```

The converter writes a **new** XML file and preserves the report's exit code
(0 match, 1 mismatch, 2 no verdict). Malformed input, missing reports, or an
existing output also exit 2 without creating a replacement. Each sampled frame
has its status and changed ratio; an exceeded exact-channel limit is a failed case,
even when changed area is zero. A no-verdict report adds an error case, so an
empty incomplete comparison is not a successful empty test suite. The XML
deliberately excludes arbitrary report text, composition identifiers, errors,
paths, props, and image data. Inspect the fuller report locally for details.

For example, a GitHub Actions job can preserve the actual comparison result
and archive the JUnit XML for CI tools that consume it. Use a fresh output
directory, with the renderer's usual dependencies and browser already set up:

```yaml
- name: Check sampled frames
  id: parity
  shell: bash
  run: |
    work="$(mktemp -d)"
    status=0
    node dist/src/cli.js project.json --out "$work/report" || status=$?
    if test -f "$work/report/report.json"; then
      converted=0
      node scripts/report-junit.mjs "$work/report/report.json" --out "$work/parity.xml" || converted=$?
      if ! test -f "$work/parity.xml" || test "$converted" -ne "$status"; then
        exit 2
      fi
      printf 'junit=%s\n' "$work/parity.xml" >> "$GITHUB_OUTPUT"
    elif test "$status" -eq 0; then
      exit 2
    fi
    exit "$status"
- name: Archive sampled-frame JUnit data
  if: always() && steps.parity.outputs.junit != ''
  uses: actions/upload-artifact@v4
  with:
    name: parity-junit
    path: ${{ steps.parity.outputs.junit }}
    if-no-files-found: error
```

This uploads only the bounded JUnit report, not the rendered assets or private
composition. A new temporary directory is used for every invocation; the artifact
step receives a path only after successful conversion. GitHub's artifact upload
does not itself create a JUnit dashboard.

## Why not just run `remotion still`?

You can already seek the same frame in the Player, take a screenshot, and run [`remotion still`](https://www.remotion.dev/docs/cli/still) with the same frame and props. That is the manual baseline, and it works well for a one-off visual check. FrameProof automates the repeatable part: aligning both captures, comparing sampled frames, saving a report, and returning a status CI can read. It uses Remotion as the renderer and does not claim to render faster or better than it.

## Scope

This is an early check for deterministic, locally runnable Remotion compositions. It does not test an app's surrounding CSS or interactions, every timeline frame, audio, encoded-video playback, or browser/OS parity. Both paths use the same selected browser executable, but the preview and renderer have different roles and may use different launch settings. Prefer fonts and assets bundled directly with the component. The Player harness serves only its generated files; it is not a substitute for your app's public asset server or for remotely loaded assets. Font availability, browser versions, OS image and time-dependent logic can change pixels; pin those inputs for useful comparisons. Do not use it to execute a composition you do not trust: bundling and rendering loads project code. FrameProof's original source is MIT-licensed. [Remotion uses a separate license](https://www.remotion.dev/docs/license/faq); check the license shipped with the installed version before organizational use.

## Development

```sh
npm test
npm run test:integration  # canonical server comparison
npm run test:web          # distinct browser export comparison
```

The integration suite requires a runnable browser. Containers that block a browser's local networking facilities may prevent a comparison; a supplied executable alone does not fix host restrictions. It exercises the matching and intentionally drifting fixtures; the examples are functional checks, not a speed or quality benchmark.

[MIT License](LICENSE).

## Exact RGBA triage (0.2)

The frame verdict is still the perceptual changed-area check by default. In addition, every compared frame now records the count of exactly different decoded RGBA pixels, the largest absolute channel difference (0 to 255), the exact difference bounds, and the first peak's coordinate/channel and source values. Open the expandable crop for a magnified preview, export and amplified difference. Coordinates are top-left, zero-based. The amplified image is diagnostic only; it does not affect verdicts.

Add an optional integer `"max_channel_delta": 2` inside `tolerance` if you want CI to fail independently of the changed-area gate when any decoded channel differs by more than 2. Equality still passes. A gate of 0 requires decoded RGBA equality (even RGB values under fully transparent pixels). File-byte differences, color-profile equivalence and font correctness are not measured.

Try the original synthetic pair on the browser backend:

~~~
node dist/src/cli.js examples/basic/web-subtle.json --backend web --out ./subtle-info
node dist/src/cli.js examples/basic/web-subtle-strict.json --backend web --out ./subtle-gate
~~~

The same three-level red-channel change is visible in the diagnostic evidence in both runs. The first command is expected to exit 0 under the unchanged area tolerance; the second is expected to exit 1 due to the optional channel ceiling. Neither claims canonical/server export parity.

This feature is motivated by [December 16 Remotion issue #14196](https://github.com/remotion-dev/remotion/issues/14196), where a reporter found up to three channel levels of difference, and [December 17 issue #14220](https://github.com/remotion-dev/remotion/issues/14220), where a subtle edge difference needed magnification. Our fixture is not those projects and does not fix or reproduce either upstream bug.
