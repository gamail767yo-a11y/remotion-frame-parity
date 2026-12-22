# Changes in 0.2.0

| Observed problem | Local change | Verification |
| --- | --- | --- |
| Small channel differences can look like a perceptual pass; screenshot-only triage may hide a few affected pixels. [#14196](https://github.com/remotion-dev/remotion/issues/14196), [#14220](https://github.com/remotion-dev/remotion/issues/14220) | Exact RGBA quantities, top-left bounds, deterministic peak coordinates, and a viewable nearest-neighbor crop for sampled frames. | Synthetic PNG tests span equality, clipping, alpha, channel ties, and 1–3-level drift. |
| Users may want their own stricter CI policy while keeping the old default. | Optional per-channel ceiling (0–255) independently fails the comparison when exceeded. | Genuine Remotion Player and browser-rendered stills from the same synthetic clip tested with/without the ceiling. |

Still not verified here: canonical server-rendered pixels, Safari/WebKit, the upstream mask/canvas examples, or full videos. The pinned canonical renderer still requires local network-interface enumeration before configuring even an explicit port; the available cloud environment denies that operation. No fallback or change to that restriction.
