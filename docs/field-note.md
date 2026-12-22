# The changed-pixel count was zero. Frame 8 still differed.

In the synthetic `SubtleCard` composition, frame 2 matches exactly. At frame 8, Pixelmatch still counts **zero** changed pixels at the selected threshold. The exact RGBA comparison finds 192 differing pixels within a 16 × 12 patch, with a peak channel delta of 3.

A separate maximum channel delta of 2 makes frame 8 fail. Both results describe the same pixels, using different criteria. This comparison covers the selected frames; it does not speak for every frame, audio, or the encoded video.

[Exact frame measurements](../proof/subtle-strict/report.json) · [Report preview](../proof/zoom-desktop.png)
