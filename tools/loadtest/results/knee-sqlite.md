## Summary by concurrency

| clients | tasks ok / total | voice first action p50 / p95 (ms) | gateway overhead p50 / p95 (ms) | action to next p50 / p95 (ms) | overhead p50 / p95 (ms) | CPU (% of 1 core) | loop lag p99 / max (ms) | RSS peak (MB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 20 | 407 / 407 | 184 / 243 | 9 / 25 | 180 / 227 | 7 / 34 | 76 | 32.5 / 63.3 | 157 |
| 30 | 553 / 553 | 199 / 378 | 13 / 196 | 191 / 247 | 10 / 47 | 95 | 39.0 / 63.9 | 163 |
| 40 | 605 / 605 | 231 / 471 | 25 / 264 | 223 / 302 | 22 / 67 | 98 | 53.4 / 104.2 | 169 |

## 20 concurrent clients

Run: 26.5 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 407 (920.3/min) |
| tasks with correct outcome | 407 (100.0 %) |
| clean tasks correct | 226 / 226 |
| tasks with drop or barge-in correct | 181 / 181 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 2006 of 2397 / 2964 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 20 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 180 | 184 / 243 / 424 | 538 |
|   of which gateway overhead | 180 | 9 / 25 / 244 | 365 |
| typed instruction to first action.request | 198 | 182 / 318 / 503 | 542 |
|   of which gateway overhead | 198 | 8 / 137 / 327 | 376 |
| action.result to next action.request (NFR-02) | 828 | 180 / 227 / 247 | 284 |
|   of which gateway overhead | 828 | 7 / 34 / 76 | 100 |
|     before the planner is called | 828 | 2 / 30 / 71 | 99 |
|     after the planner's last token | 828 | 4 / 11 / 16 | 28 |
| batched step: previous result to next request (no model turn) | 195 | 52 / 197 / 220 | 233 |
| resume (socket open to session.ready + replay) | 129 | 9 / 40 / 55 | 91 |
| session start (connect to session.ready) | 407 | 10 / 46 / 75 | 102 |
| session stop (user.stop to socket closed) | 407 | 10 / 44 / 73 | 87 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 491 |
| client to server messages / s | 243 |
| media frames to client / s | 170 |
| UI actions executed (aggregate / min) | 1556 (3518/min) |
| UI actions / min per session (p50 / p95) | 296 / 517 |
| process CPU (user + system) | 18.2 s + 2.0 s = 76 % of one core |
| event-loop lag p50 / p99 / max / mean | 1.4 / 32.5 / 63.3 / 3.5 ms |
| RSS start / peak / end | 137 / 157 / 157 MB |
| heap start / peak / after drain + GC | 33 / 59 / 35 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 29.

Gateway counters: connections_total=536, sessions_started_total=407, sessions_resumed_total=129, messages_in_total=6951, messages_out_total=13259, media_frames_in_total=4898, media_frames_out_total=4514, tasks_success=380, tasks_aborted=32, sessions_ended_total{reason="user_stop"}=407

Gateway warn/error log events: warn telemetry.rejected x6034 (count=2)

## 30 concurrent clients

Run: 26.3 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 553 (1261.9/min) |
| tasks with correct outcome | 553 (100.0 %) |
| clean tasks correct | 294 / 294 |
| tasks with drop or barge-in correct | 259 / 259 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 2720 of 3256 / 4050 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 30 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 252 | 199 / 378 / 515 | 553 |
|   of which gateway overhead | 252 | 13 / 196 / 337 | 376 |
| typed instruction to first action.request | 253 | 195 / 352 / 512 | 616 |
|   of which gateway overhead | 253 | 12 / 150 / 340 | 442 |
| action.result to next action.request (NFR-02) | 1095 | 191 / 247 / 286 | 328 |
|   of which gateway overhead | 1095 | 10 / 47 / 86 | 119 |
|     before the planner is called | 1095 | 4 / 38 / 77 | 112 |
|     after the planner's last token | 1095 | 5 / 15 / 31 | 40 |
| batched step: previous result to next request (no model turn) | 250 | 50 / 223 / 249 | 273 |
| resume (socket open to session.ready + replay) | 182 | 24 / 90 / 119 | 141 |
| session start (connect to session.ready) | 553 | 24 / 97 / 136 | 157 |
| session stop (user.stop to socket closed) | 553 | 22 / 73 / 98 | 127 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 672 |
| client to server messages / s | 329 |
| media frames to client / s | 226 |
| UI actions executed (aggregate / min) | 2078 (4742/min) |
| UI actions / min per session (p50 / p95) | 273 / 471 |
| process CPU (user + system) | 22.5 s + 2.3 s = 95 % of one core |
| event-loop lag p50 / p99 / max / mean | 3.4 / 39.0 / 63.9 / 6.1 ms |
| RSS start / peak / end | 155 / 163 / 162 MB |
| heap start / peak / after drain + GC | 35 / 65 / 37 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 48.

Gateway counters: connections_total=735, sessions_started_total=553, sessions_resumed_total=182, messages_in_total=9327, messages_out_total=17990, media_frames_in_total=7030, media_frames_out_total=5947, tasks_success=522, tasks_aborted=36, sessions_ended_total{reason="user_stop"}=553

Gateway warn/error log events: warn telemetry.rejected x8109 (count=2)

## 40 concurrent clients

Run: 27.2 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 605 (1333.5/min) |
| tasks with correct outcome | 605 (100.0 %) |
| clean tasks correct | 338 / 338 |
| tasks with drop or barge-in correct | 267 / 267 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 2943 of 3535 / 4418 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 40 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 279 | 231 / 471 / 627 | 1007 |
|   of which gateway overhead | 279 | 25 / 264 / 432 | 809 |
| typed instruction to first action.request | 270 | 234 / 399 / 661 | 716 |
|   of which gateway overhead | 270 | 25 / 188 / 420 | 490 |
| action.result to next action.request (NFR-02) | 1222 | 223 / 302 / 362 | 479 |
|   of which gateway overhead | 1222 | 22 / 67 / 146 | 281 |
|     before the planner is called | 1222 | 10 / 51 / 130 | 263 |
|     after the planner's last token | 1222 | 10 / 32 / 43 | 74 |
| batched step: previous result to next request (no model turn) | 275 | 76 / 261 / 287 | 292 |
| resume (socket open to session.ready + replay) | 182 | 80 / 175 / 225 | 327 |
| session start (connect to session.ready) | 605 | 74 / 169 / 214 | 338 |
| session stop (user.stop to socket closed) | 605 | 63 / 121 / 170 | 277 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 709 |
| client to server messages / s | 350 |
| media frames to client / s | 241 |
| UI actions executed (aggregate / min) | 2278 (5021/min) |
| UI actions / min per session (p50 / p95) | 231 / 393 |
| process CPU (user + system) | 23.9 s + 2.9 s = 98 % of one core |
| event-loop lag p50 / p99 / max / mean | 9.1 / 53.4 / 104.2 / 12.2 ms |
| RSS start / peak / end | 161 / 169 / 169 MB |
| heap start / peak / after drain + GC | 37 / 69 / 39 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 56.

Gateway counters: connections_total=787, sessions_started_total=605, sessions_resumed_total=182, messages_in_total=10256, messages_out_total=19659, media_frames_in_total=7893, media_frames_out_total=6580, tasks_success=571, tasks_aborted=38, sessions_ended_total{reason="user_stop"}=605

Gateway warn/error log events: warn telemetry.rejected x8853 (count=2)
