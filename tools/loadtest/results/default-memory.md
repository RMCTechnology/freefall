## Summary by concurrency

| clients | tasks ok / total | voice first action p50 / p95 (ms) | gateway overhead p50 / p95 (ms) | action to next p50 / p95 (ms) | overhead p50 / p95 (ms) | CPU (% of 1 core) | loop lag p99 / max (ms) | RSS peak (MB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 264 / 264 | 172 / 202 | 4 / 17 | 171 / 212 | 3 / 26 | 38 | 21.8 / 46.0 | 203 |
| 50 | 1047 / 1047 | 200 / 372 | 12 / 195 | 196 / 264 | 12 / 55 | 109 | 50.6 / 87.3 | 209 |
| 100 | 1208 / 1208 | 242 / 726 | 25 / 512 | 234 / 315 | 25 / 80 | 114 | 61.5 / 89.0 | 219 |
| 200 | 1254 / 1254 | 240 / 498 | 26 / 285 | 235 / 313 | 27 / 77 | 114 | 58.2 / 86.9 | 233 |

## 10 concurrent clients

Run: 30.8 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, memory storage.

| Metric | value |
| --- | ---: |
| tasks completed | 264 (514.4/min) |
| tasks with correct outcome | 264 (100.0 %) |
| clean tasks correct | 146 / 146 |
| tasks with drop or barge-in correct | 118 / 118 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 1300 of 1543 / 1908 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 10 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 116 | 172 / 202 / 415 | 478 |
|   of which gateway overhead | 116 | 4 / 17 / 231 | 310 |
| typed instruction to first action.request | 122 | 171 / 198 / 333 | 337 |
|   of which gateway overhead | 122 | 3 / 11 / 166 | 168 |
| action.result to next action.request (NFR-02) | 515 | 171 / 212 / 220 | 242 |
|   of which gateway overhead | 515 | 3 / 26 / 49 | 60 |
|     before the planner is called | 515 | 2 / 13 / 48 | 58 |
|     after the planner's last token | 515 | 2 / 4 / 6 | 25 |
| batched step: previous result to next request (no model turn) | 93 | 24 / 180 / 195 | 196 |
| resume (socket open to session.ready + replay) | 85 | 3 / 8 / 16 | 19 |
| session start (connect to session.ready) | 264 | 3 / 13 / 64 | 81 |
| session stop (user.stop to socket closed) | 264 | 2 / 9 / 26 | 31 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 266 |
| client to server messages / s | 130 |
| media frames to client / s | 92 |
| UI actions executed (aggregate / min) | 960 (1871/min) |
| UI actions / min per session (p50 / p95) | 326 / 565 |
| process CPU (user + system) | 11.2 s + 0.6 s = 38 % of one core |
| event-loop lag p50 / p99 / max / mean | 0.2 / 21.8 / 46.0 / 0.9 ms |
| RSS start / peak / end | 102 / 203 / 202 MB |
| heap start / peak / after drain + GC | 25 / 105 / 39 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 26.

Gateway counters: connections_total=349, sessions_started_total=264, sessions_resumed_total=85, messages_in_total=4306, messages_out_total=8346, media_frames_in_total=3110, media_frames_out_total=2832, tasks_success=249, tasks_aborted=18, sessions_ended_total{reason="user_stop"}=264

Gateway warn/error log events: warn telemetry.rejected x3762 (count=2)

## 50 concurrent clients

Run: 31.9 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, memory storage.

| Metric | value |
| --- | ---: |
| tasks completed | 1047 (1970.5/min) |
| tasks with correct outcome | 1047 (100.0 %) |
| clean tasks correct | 583 / 583 |
| tasks with drop or barge-in correct | 464 / 464 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 5104 of 6110 / 7612 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 50 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 473 | 200 / 372 / 552 | 840 |
|   of which gateway overhead | 473 | 12 / 195 / 361 | 652 |
| typed instruction to first action.request | 481 | 199 / 399 / 560 | 668 |
|   of which gateway overhead | 481 | 12 / 191 / 371 | 476 |
| action.result to next action.request (NFR-02) | 2120 | 196 / 264 / 302 | 395 |
|   of which gateway overhead | 2120 | 12 / 55 / 98 | 145 |
|     before the planner is called | 2120 | 6 / 44 / 88 | 131 |
|     after the planner's last token | 2120 | 5 / 17 / 36 | 84 |
| batched step: previous result to next request (no model turn) | 494 | 61 / 229 / 260 | 281 |
| resume (socket open to session.ready + replay) | 325 | 35 / 102 / 143 | 153 |
| session start (connect to session.ready) | 1047 | 31 / 109 / 145 | 183 |
| session stop (user.stop to socket closed) | 1047 | 26 / 92 / 123 | 140 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 1040 |
| client to server messages / s | 517 |
| media frames to client / s | 356 |
| UI actions executed (aggregate / min) | 3975 (7481/min) |
| UI actions / min per session (p50 / p95) | 261 / 471 |
| process CPU (user + system) | 33.2 s + 1.7 s = 109 % of one core |
| event-loop lag p50 / p99 / max / mean | 3.6 / 50.6 / 87.3 / 7.5 ms |
| RSS start / peak / end | 203 / 209 / 207 MB |
| heap start / peak / after drain + GC | 39 / 94 / 51 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 93.

Gateway counters: connections_total=1372, sessions_started_total=1047, sessions_resumed_total=325, messages_in_total=17728, messages_out_total=33798, media_frames_in_total=12871, media_frames_out_total=11377, tasks_success=982, tasks_aborted=73, sessions_ended_total{reason="user_stop"}=1047

Gateway warn/error log events: warn telemetry.rejected x15428 (count=2)

## 100 concurrent clients

Run: 32.8 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, memory storage.

| Metric | value |
| --- | ---: |
| tasks completed | 1208 (2211.5/min) |
| tasks with correct outcome | 1208 (100.0 %) |
| clean tasks correct | 673 / 673 |
| tasks with drop or barge-in correct | 535 / 535 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 5907 of 7080 / 8805 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 74 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 549 | 242 / 726 / 1348 | 1497 |
|   of which gateway overhead | 549 | 25 / 512 / 1133 | 1282 |
| typed instruction to first action.request | 558 | 245 / 419 / 1352 | 1647 |
|   of which gateway overhead | 558 | 29 / 205 / 1129 | 1418 |
| action.result to next action.request (NFR-02) | 2446 | 234 / 315 / 370 | 432 |
|   of which gateway overhead | 2446 | 25 / 80 / 142 | 221 |
|     before the planner is called | 2446 | 12 / 58 / 127 | 207 |
|     after the planner's last token | 2446 | 11 / 36 / 51 | 79 |
| batched step: previous result to next request (no model turn) | 638 | 90 / 280 / 304 | 323 |
| resume (socket open to session.ready + replay) | 356 | 671 / 855 / 1057 | 1195 |
| session start (connect to session.ready) | 1208 | 666 / 912 / 1078 | 1196 |
| session stop (user.stop to socket closed) | 1208 | 81 / 148 / 177 | 206 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 1178 |
| client to server messages / s | 589 |
| media frames to client / s | 399 |
| UI actions executed (aggregate / min) | 4643 (8500/min) |
| UI actions / min per session (p50 / p95) | 213 / 378 |
| process CPU (user + system) | 35.9 s + 1.6 s = 114 % of one core |
| event-loop lag p50 / p99 / max / mean | 10.6 / 61.5 / 89.0 / 14.7 ms |
| RSS start / peak / end | 205 / 219 / 218 MB |
| heap start / peak / after drain + GC | 51 / 111 / 55 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 101.

Gateway counters: connections_total=1564, sessions_started_total=1208, sessions_resumed_total=356, messages_in_total=20805, messages_out_total=39338, media_frames_in_total=15141, media_frames_out_total=13129, tasks_success=1143, tasks_aborted=71, sessions_ended_total{reason="user_stop"}=1208

Gateway warn/error log events: warn telemetry.rejected x17992 (count=2)

## 200 concurrent clients

Run: 35.2 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, memory storage.

| Metric | value |
| --- | ---: |
| tasks completed | 1254 (2137.5/min) |
| tasks with correct outcome | 1254 (100.0 %) |
| clean tasks correct | 701 / 701 |
| tasks with drop or barge-in correct | 553 / 553 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 6141 of 7419 / 9112 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 73 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 595 | 240 / 498 / 3501 | 3745 |
|   of which gateway overhead | 595 | 26 / 285 / 3302 | 3522 |
| typed instruction to first action.request | 564 | 244 / 440 / 3467 | 3700 |
|   of which gateway overhead | 564 | 30 / 210 / 3258 | 3487 |
| action.result to next action.request (NFR-02) | 2523 | 235 / 313 / 359 | 471 |
|   of which gateway overhead | 2523 | 27 / 77 / 145 | 254 |
|     before the planner is called | 2523 | 12 / 56 / 131 | 206 |
|     after the planner's last token | 2523 | 12 / 35 / 49 | 86 |
| batched step: previous result to next request (no model turn) | 677 | 78 / 278 / 310 | 345 |
| resume (socket open to session.ready + replay) | 372 | 2814 / 3075 / 3136 | 3249 |
| session start (connect to session.ready) | 1254 | 2771 / 3075 / 3189 | 3269 |
| session stop (user.stop to socket closed) | 1254 | 82 / 149 / 170 | 195 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 1146 |
| client to server messages / s | 569 |
| media frames to client / s | 384 |
| UI actions executed (aggregate / min) | 4824 (8223/min) |
| UI actions / min per session (p50 / p95) | 210 / 376 |
| process CPU (user + system) | 38.5 s + 1.6 s = 114 % of one core |
| event-loop lag p50 / p99 / max / mean | 11.0 / 58.2 / 86.9 / 14.7 ms |
| RSS start / peak / end | 217 / 233 / 232 MB |
| heap start / peak / after drain + GC | 55 / 120 / 58 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 95.

Gateway counters: connections_total=1626, sessions_started_total=1254, sessions_resumed_total=372, messages_in_total=21581, messages_out_total=41131, media_frames_in_total=15981, media_frames_out_total=13574, tasks_success=1190, tasks_aborted=78, sessions_ended_total{reason="user_stop"}=1254

Gateway warn/error log events: warn telemetry.rejected x18635 (count=2)
