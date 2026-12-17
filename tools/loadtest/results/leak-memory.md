## Summary by concurrency

| clients | tasks ok / total | voice first action p50 / p95 (ms) | gateway overhead p50 / p95 (ms) | action to next p50 / p95 (ms) | overhead p50 / p95 (ms) | CPU (% of 1 core) | loop lag p99 / max (ms) | RSS peak (MB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 50 | 2156 / 2156 | 197 / 374 | 11 / 194 | 193 / 252 | 10 / 51 | 112 | 43.5 / 83.3 | 228 |

## 50 concurrent clients

Run: 62.4 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, memory storage.

| Metric | value |
| --- | ---: |
| tasks completed | 2156 (2073.1/min) |
| tasks with correct outcome | 2156 (100.0 %) |
| clean tasks correct | 1187 / 1187 |
| tasks with drop or barge-in correct | 969 / 969 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 10548 of 12716 / 15649 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 50 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 994 | 197 / 374 / 534 | 709 |
|   of which gateway overhead | 994 | 11 / 194 / 349 | 509 |
| typed instruction to first action.request | 992 | 196 / 327 / 544 | 713 |
|   of which gateway overhead | 992 | 11 / 146 / 351 | 507 |
| action.result to next action.request (NFR-02) | 4361 | 193 / 252 / 292 | 366 |
|   of which gateway overhead | 4361 | 10 / 51 / 91 | 153 |
|     before the planner is called | 4361 | 5 / 38 / 85 | 147 |
|     after the planner's last token | 4361 | 5 / 16 / 35 | 67 |
| batched step: previous result to next request (no model turn) | 1141 | 60 / 227 / 254 | 300 |
| resume (socket open to session.ready + replay) | 672 | 31 / 106 / 137 | 185 |
| session start (connect to session.ready) | 2156 | 28 / 102 / 140 | 241 |
| session stop (user.stop to socket closed) | 2156 | 24 / 83 / 114 | 184 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 1106 |
| client to server messages / s | 549 |
| media frames to client / s | 374 |
| UI actions executed (aggregate / min) | 8318 (7998/min) |
| UI actions / min per session (p50 / p95) | 267 / 483 |
| process CPU (user + system) | 66.8 s + 3.1 s = 112 % of one core |
| event-loop lag p50 / p99 / max / mean | 3.8 / 43.5 / 83.3 / 7.0 ms |
| RSS start / peak / end | 100 / 228 / 228 MB |
| heap start / peak / after drain + GC | 25 / 125 / 65 MB |

Post-GC heap every 10 s: 45 MB @ 10 s (315 tasks, 47 live); 50 MB @ 20 s (649 tasks, 48 live); 55 MB @ 30 s (1011 tasks, 46 live); 61 MB @ 40 s (1361 tasks, 49 live); 67 MB @ 50 s (1725 tasks, 48 live); 71 MB @ 60 s (2106 tasks, 49 live).

Heap growth: 15.0 KB per completed task (least squares over the samples after 5 s).

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 170.

Gateway counters: connections_total=2828, sessions_started_total=2156, sessions_resumed_total=672, messages_in_total=36925, messages_out_total=70369, media_frames_in_total=26387, media_frames_out_total=23363, tasks_success=2033, tasks_aborted=149, sessions_ended_total{reason="user_stop"}=2156

Gateway warn/error log events: warn telemetry.rejected x32175 (count=2)
