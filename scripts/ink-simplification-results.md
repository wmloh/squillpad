# Stored ink simplification evaluation

Retain every committed ink sample and keep the lossless packed representation. The tested simplifier preserves endpoints and keeps the centerline within the target tolerance on this corpus. Those guarantees are insufficient for selection, erasing, and export, which consume the stored sample sequence. Dropping collinear samples can change where the outline is smoothed and where the segment eraser places new samples.

## Reproduction

Run from the repository root with workspace dependencies and Playwright Chromium installed. The driver emits per-stroke results as JSON.

```sh
pnpm exec playwright install chromium
pnpm run build:shared
node --import tsx scripts/ink-simplification-comparison.mjs > ink-simplification.json
```

The deterministic [corpus](ink-simplification-corpus.mjs) covers 14 synthetic strokes and 2,131 samples. It includes printed and cursive handwriting, a tight handwritten return, right and acute corners, a closed loop and a self-crossing loop, a pen tap and micro-drag, two slowly sampled lines, and three highlighter marks with varying widths, smoothing, and opacity. Each variant starts with the canonical ink record used when a completed gesture remains ink after shape recognition. The candidate filters a copy using the existing Ramer–Douglas–Peucker render decimator. Zero bypasses the filter. No active drawing path, shape recognition, or notebook data is involved.

## Method

- **Size and local commit.** Count complete current-format canonical JSONL record lines with their line endings and sum the emitted Yjs insertion updates separately. The compact writer can choose paired points on individual records. Time record construction, optional simplification, immutable insertion, the packed live Yjs mutation and synchronous projection, including update encoding. Each run times 700 inserts per tolerance over pages of 0–13 existing strokes after 15 warmup rounds. The driver rotates tolerance and stroke order. Timing excludes browser paint, network acknowledgement, and disk writes.
- **Geometry and zoom.** Check both endpoints and compare all four bounds edges. Measure bidirectional centerline deviation from a mesh spaced at most 0.25 world units to the opposite polyline. Use the app's SVG outline with its zoom-dependent decimation at 0.1×, 1×, 2×, and 8×. Compare per-stroke Chromium rasters in a common transparent frame. The reported difference is the sum of absolute alpha changes divided by the summed per-pixel maximum alpha of the pair.
- **Interaction.** Use the app's ink hit test with its four-screen-pixel margin at each zoom, and its lasso test with small squares around the edge. Probe stroke and segment erasing with taps, grazing sweeps, and through-stroke cuts at a radius of two world units. Count changes in whether the stroke erases and how many fragments survive. When fragment counts match, compare corresponding fragment endpoints in stroke order. Edge-focused probes expose threshold changes and do not estimate how often people encounter them.
- **Export.** Compare the automatic SVG output dimensions and rasterize the real SVG export with a fixed region at 1× and 4× to compare the outlines. Chromium rasterizes the export SVG in memory, with transparent backgrounds for the alpha comparison.

## Geometry and raster results

All original endpoints and automatic SVG output dimensions were preserved. Each raster cell gives the largest difference across the 14 strokes at that zoom or export scale.

| Tolerance (world units) | Max centerline deviation | Max bounds edge shift | Canvas 0.1× | Canvas 1× | Canvas 2× | Canvas 8× | SVG 1× | SVG 4× |
| ----------------------: | -----------------------: | --------------------: | ----------: | --------: | --------: | --------: | -----: | -----: |
|                       0 |                        0 |                     0 |          0% |        0% |        0% |        0% |     0% |     0% |
|                   0.001 |                  0.00071 |                     0 |          0% |        0% |        0% |        0% | 92.16% | 92.05% |
|                 0.01875 |                  0.01866 |                     0 |          0% |        0% |        0% |     0.05% | 92.16% | 92.05% |
|                    0.05 |                  0.04986 |                 0.038 |          0% |        0% |        0% |    42.28% | 92.16% | 92.05% |
|                     0.1 |                  0.09963 |                 0.060 |          0% |        0% |    27.39% |    70.78% | 92.16% | 92.05% |
|                    0.25 |                  0.24432 |                 0.060 |          0% |    31.11% |    33.62% |    70.78% | 92.16% | 92.05% |
|                     0.5 |                  0.49518 |                 0.060 |          0% |    43.56% |    51.92% |    70.78% | 92.16% | 92.05% |

At 0.001, all canvas comparisons matched and seven of fourteen stroke exports changed. The right-angle trace went from 109 samples to five with no measurable centerline or bounds shift. The lossless SVG smooths around each corner using its nearest original samples. After simplification, the nearest samples sit at the ends of whole edges, yielding a very different outline. The existing canvas decimation already drops those collinear samples on both sides of the comparison.

## Interaction results

Click counts use 1,272 probes per zoom, lasso counts use 1,272 probes, and each erasing mode uses 2,650 probes.

| Tolerance | Click flips at 0.1× / 1× / 2× / 8× | Lasso flips | Whole-stroke erase flips | Segment fragment count changes | Max segment endpoint shift (world units) |
| --------: | ---------------------------------- | ----------: | -----------------------: | -----------------------------: | ---------------------------------------: |
|         0 | 0 / 0 / 0 / 0                      |           0 |                        0 |                              0 |                                        0 |
|     0.001 | 12 / 33 / 45 / 47                  |          47 |                       79 |                             98 |                                    1.471 |
|   0.01875 | 23 / 56 / 71 / 73                  |          67 |                      105 |                            144 |                                    1.583 |
|      0.05 | 51 / 99 / 123 / 135                |         131 |                      190 |                            269 |                                    6.046 |
|       0.1 | 98 / 180 / 203 / 228               |         232 |                      301 |                            451 |                                    7.385 |
|      0.25 | 141 / 256 / 290 / 317              |         325 |                      455 |                            631 |                                    7.385 |
|       0.5 | 158 / 287 / 314 / 343              |         350 |                      482 |                            659 |                                    7.385 |

For point taps, the whole-stroke eraser checks the distances to stored samples. After a through-stroke cut, segment erasing creates its own equally spaced points between stored vertices. Both behaviors can change when collinear input samples are removed. The segment endpoint shifts therefore exceed the centerline tolerances.

## Size and local commit results

Three runs on WSL2 with an AMD Ryzen AI 9 HX 370, Node 24.20.0, and Chromium 153.0.8010.12 produced identical size and fidelity results. Each timing cell shows the median of the three run percentiles, with the observed range in parentheses. The spread at several tolerances limits conclusions about small commit-time differences.

| Tolerance | Points | Canonical bytes | Canonical savings | Yjs update bytes | Commit p50 (µs) | Commit p95 (µs) |
| --------: | -----: | --------------: | ----------------: | ---------------: | --------------: | --------------: |
|         0 |  2,131 |          12,984 |                0% |           12,465 |   139 (137–146) |   363 (340–437) |
|     0.001 |  1,692 |          10,792 |             16.9% |           10,819 |   212 (191–824) | 683 (642–2,207) |
|   0.01875 |  1,324 |           8,980 |             30.8% |            9,456 |   201 (177–800) | 644 (607–2,288) |
|      0.05 |    953 |           7,164 |             44.8% |            8,089 |   166 (154–706) | 618 (578–2,214) |
|       0.1 |    563 |           5,223 |             59.8% |            6,638 |   137 (118–491) | 523 (487–2,087) |
|      0.25 |    182 |           3,299 |             74.6% |            5,190 |   140 (109–486) | 481 (352–1,755) |
|       0.5 |    150 |           3,135 |             75.9% |            5,066 |   135 (110–504) | 398 (362–1,589) |

At 0.001, the corpus saved 16.9% in canonical record bytes and 13.2% in insertion update bytes, with slower local commit medians and changes in export, selection, and erasing. Higher tolerances saved more space and increased the observed fidelity differences. The results support retaining all samples with the current consumers of stored geometry.
