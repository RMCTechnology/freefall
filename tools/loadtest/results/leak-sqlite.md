## Summary by concurrency

| clients | tasks ok / total | voice first action p50 / p95 (ms) | gateway overhead p50 / p95 (ms) | action to next p50 / p95 (ms) | overhead p50 / p95 (ms) | CPU (% of 1 core) | loop lag p99 / max (ms) | RSS peak (MB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 50 | 2220 / 2220 | 276 / 735 | 38 / 480 | 273 / 365 | 40 / 100 | 99 | 71.7 / 101.4 | 181 |

## 50 concurrent clients

Run: 102.3 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 2220 (1302.6/min) |
| tasks with correct outcome | 2220 (100.0 %) |
| clean tasks correct | 1222 / 1222 |
| tasks with drop or barge-in correct | 998 / 998 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 10877 of 13089 / 16205 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 48 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 1022 | 276 / 735 / 1027 | 1217 |
|   of which gateway overhead | 1022 | 38 / 480 / 744 | 998 |
| typed instruction to first action.request | 1025 | 288 / 739 / 989 | 1249 |
|   of which gateway overhead | 1025 | 50 / 518 / 750 | 973 |
| action.result to next action.request (NFR-02) | 4561 | 273 / 365 / 440 | 525 |
|   of which gateway overhead | 4561 | 40 / 100 / 190 | 271 |
|     before the planner is called | 4561 | 19 / 68 / 160 | 243 |
|     after the planner's last token | 4561 | 18 / 44 / 61 | 106 |
| batched step: previous result to next request (no model turn) | 1220 | 106 / 320 / 355 | 402 |
| resume (socket open to session.ready + replay) | 697 | 215 / 388 / 480 | 611 |
| session start (connect to session.ready) | 2220 | 207 / 361 / 440 | 650 |
| session stop (user.stop to socket closed) | 2220 | 126 / 194 / 222 | 253 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 697 |
| client to server messages / s | 349 |
| media frames to client / s | 234 |
| UI actions executed (aggregate / min) | 8572 (5030/min) |
| UI actions / min per session (p50 / p95) | 187 / 318 |
| process CPU (user + system) | 91.5 s + 9.6 s = 99 % of one core |
| event-loop lag p50 / p99 / max / mean | 19.5 / 71.7 / 101.4 / 22.7 ms |
| RSS start / peak / end | 135 / 181 / 179 MB |
| heap start / peak / after drain + GC | 33 / 76 / 39 MB |

Post-GC heap every 10 s: 42 MB @ 10 s (180 tasks, 47 live); 43 MB @ 20 s (397 tasks, 46 live); 43 MB @ 30 s (618 tasks, 45 live); 44 MB @ 40 s (836 tasks, 42 live); 45 MB @ 50 s (1063 tasks, 43 live); 46 MB @ 60 s (1281 tasks, 46 live); 46 MB @ 70 s (1505 tasks, 44 live); 46 MB @ 80 s (1738 tasks, 48 live); 47 MB @ 90 s (1964 tasks, 45 live); 47 MB @ 100 s (2176 tasks, 43 live).

Heap growth: 2.6 KB per completed task (least squares over the samples after 5 s).

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 173.

Gateway counters: connections_total=2917, sessions_started_total=2220, sessions_resumed_total=697, messages_in_total=38450, messages_out_total=72530, media_frames_in_total=27029, media_frames_out_total=24044, tasks_success=2095, tasks_aborted=136, sessions_ended_total{reason="user_stop"}=2220

Gateway warn/error log events: warn telemetry.rejected x33232 (count=2)
