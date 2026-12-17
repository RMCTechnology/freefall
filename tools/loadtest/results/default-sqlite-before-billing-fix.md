## Summary by concurrency

| clients | tasks ok / total | voice first action p50 / p95 (ms) | gateway overhead p50 / p95 (ms) | action to next p50 / p95 (ms) | overhead p50 / p95 (ms) | CPU (% of 1 core) | loop lag p99 / max (ms) | RSS peak (MB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 259 / 259 | 175 / 209 | 6 / 14 | 174 / 216 | 5 / 38 | 44 | 24.3 / 54.3 | 155 |
| 50 | 640 / 640 | 286 / 758 | 39 / 508 | 285 / 376 | 42 / 107 | 95 | 75.3 / 121.7 | 171 |
| 100 | 689 / 689 | 297 / 2600 | 40 / 2357 | 297 / 391 | 47 / 107 | 95 | 71.9 / 97.5 | 182 |
| 200 | 716 / 960 | 295 / 4877 | 41 / 4642 | 292 / 397 | 46 / 115 | 95 | 72.1 / 112.2 | 193 |
| 400 | 590 / 2215 | 291 / 3777 | 38 / 3450 | 284 / 409 | 45 / 113 | 96 | 73.6 / 110.7 | 222 |

## 10 concurrent clients

Run: 31.6 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 259 (491.7/min) |
| tasks with correct outcome | 259 (100.0 %) |
| clean tasks correct | 145 / 145 |
| tasks with drop or barge-in correct | 114 / 114 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 1268 of 1510 / 1875 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 10 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 115 | 175 / 209 / 403 | 439 |
|   of which gateway overhead | 115 | 6 / 14 / 233 | 249 |
| typed instruction to first action.request | 119 | 176 / 204 / 315 | 342 |
|   of which gateway overhead | 119 | 6 / 16 / 147 | 173 |
| action.result to next action.request (NFR-02) | 508 | 174 / 216 / 234 | 275 |
|   of which gateway overhead | 508 | 5 / 38 / 62 | 87 |
|     before the planner is called | 508 | 2 / 22 / 57 | 83 |
|     after the planner's last token | 508 | 3 / 8 / 13 | 41 |
| batched step: previous result to next request (no model turn) | 95 | 27 / 183 / 188 | 196 |
| resume (socket open to session.ready + replay) | 82 | 4 / 19 / 35 | 53 |
| session start (connect to session.ready) | 259 | 5 / 20 / 39 | 60 |
| session stop (user.stop to socket closed) | 259 | 4 / 16 / 49 | 64 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 255 |
| client to server messages / s | 125 |
| media frames to client / s | 89 |
| UI actions executed (aggregate / min) | 945 (1794/min) |
| UI actions / min per session (p50 / p95) | 315 / 552 |
| process CPU (user + system) | 12.5 s + 1.5 s = 44 % of one core |
| event-loop lag p50 / p99 / max / mean | 0.4 / 24.3 / 54.3 / 1.7 ms |
| RSS start / peak / end | 137 / 155 / 155 MB |
| heap start / peak / after drain + GC | 33 / 57 / 35 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 25.

Gateway counters: connections_total=341, sessions_started_total=259, sessions_resumed_total=82, messages_in_total=4244, messages_out_total=8225, media_frames_in_total=3067, media_frames_out_total=2799, tasks_success=244, tasks_aborted=18, sessions_ended_total{reason="user_stop"}=259

## 50 concurrent clients

Run: 32.4 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 640 (1184.2/min) |
| tasks with correct outcome | 640 (100.0 %) |
| clean tasks correct | 353 / 353 |
| tasks with drop or barge-in correct | 287 / 287 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 3127 of 3741 / 4670 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 50 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 289 | 286 / 758 / 1017 | 1268 |
|   of which gateway overhead | 289 | 39 / 508 / 774 | 1038 |
| typed instruction to first action.request | 293 | 300 / 687 / 1063 | 1244 |
|   of which gateway overhead | 293 | 53 / 448 / 811 | 1024 |
| action.result to next action.request (NFR-02) | 1303 | 285 / 376 / 455 | 525 |
|   of which gateway overhead | 1303 | 42 / 107 / 208 | 278 |
|     before the planner is called | 1303 | 20 / 79 / 181 | 247 |
|     after the planner's last token | 1303 | 20 / 54 / 71 | 81 |
| batched step: previous result to next request (no model turn) | 322 | 116 / 334 / 366 | 420 |
| resume (socket open to session.ready + replay) | 201 | 261 / 421 / 500 | 504 |
| session start (connect to session.ready) | 640 | 252 / 395 / 499 | 550 |
| session stop (user.stop to socket closed) | 640 | 142 / 207 / 229 | 253 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 627 |
| client to server messages / s | 314 |
| media frames to client / s | 212 |
| UI actions executed (aggregate / min) | 2423 (4483/min) |
| UI actions / min per session (p50 / p95) | 180 / 285 |
| process CPU (user + system) | 27.3 s + 3.4 s = 95 % of one core |
| event-loop lag p50 / p99 / max / mean | 19.5 / 75.3 / 121.7 / 22.2 ms |
| RSS start / peak / end | 154 / 171 / 170 MB |
| heap start / peak / after drain + GC | 35 / 68 / 37 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 58.

Gateway counters: connections_total=841, sessions_started_total=640, sessions_resumed_total=201, messages_in_total=10965, messages_out_total=20716, media_frames_in_total=8122, media_frames_out_total=6925, tasks_success=605, tasks_aborted=35, sessions_ended_total{reason="user_stop"}=640

## 100 concurrent clients

Run: 34.7 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 689 (1192.1/min) |
| tasks with correct outcome | 689 (100.0 %) |
| clean tasks correct | 395 / 395 |
| tasks with drop or barge-in correct | 294 / 294 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 3360 of 4028 / 4994 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 51 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 318 | 297 / 2600 / 2984 | 3170 |
|   of which gateway overhead | 318 | 40 / 2357 / 2705 | 2914 |
| typed instruction to first action.request | 319 | 315 / 2605 / 2903 | 3333 |
|   of which gateway overhead | 319 | 60 / 2337 / 2633 | 3071 |
| action.result to next action.request (NFR-02) | 1425 | 297 / 391 / 453 | 528 |
|   of which gateway overhead | 1425 | 47 / 107 / 202 | 287 |
|     before the planner is called | 1425 | 22 / 65 / 174 | 240 |
|     after the planner's last token | 1425 | 22 / 49 / 62 | 81 |
| batched step: previous result to next request (no model turn) | 385 | 129 / 351 / 367 | 398 |
| resume (socket open to session.ready + replay) | 198 | 2025 / 2321 / 2449 | 2471 |
| session start (connect to session.ready) | 689 | 2037 / 2362 / 2470 | 2550 |
| session stop (user.stop to socket closed) | 689 | 153 / 229 / 252 | 272 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 632 |
| client to server messages / s | 318 |
| media frames to client / s | 213 |
| UI actions executed (aggregate / min) | 2647 (4580/min) |
| UI actions / min per session (p50 / p95) | 174 / 283 |
| process CPU (user + system) | 29.1 s + 3.7 s = 95 % of one core |
| event-loop lag p50 / p99 / max / mean | 22.3 / 71.9 / 97.5 / 24.9 ms |
| RSS start / peak / end | 168 / 182 / 180 MB |
| heap start / peak / after drain + GC | 37 / 74 / 39 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 52.

Gateway counters: connections_total=887, sessions_started_total=689, sessions_resumed_total=198, messages_in_total=11889, messages_out_total=22353, media_frames_in_total=8529, media_frames_out_total=7442, tasks_success=649, tasks_aborted=41, sessions_ended_total{reason="user_stop"}=689

## 200 concurrent clients

Run: 37.8 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 960 (1523.9/min) |
| tasks with correct outcome | 716 (74.6 %) |
| clean tasks correct | 400 / 522 |
| tasks with drop or barge-in correct | 316 / 438 |
| failure kinds | start_failed 233, timeout 11, exception 11, checks 11, stop_failed 11 |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 3483 of 4173 / 5202 |
| sessions still live after drain | 11 |
| peak concurrent active sessions | 52 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 327 | 295 / 4877 / 5514 | 5807 |
|   of which gateway overhead | 327 | 41 / 4642 / 5252 | 5510 |
| typed instruction to first action.request | 343 | 312 / 4809 / 5495 | 5717 |
|   of which gateway overhead | 343 | 59 / 4573 / 5268 | 5511 |
| action.result to next action.request (NFR-02) | 1448 | 292 / 397 / 479 | 627 |
|   of which gateway overhead | 1448 | 46 / 115 / 212 | 277 |
|     before the planner is called | 1448 | 21 / 76 / 188 | 241 |
|     after the planner's last token | 1448 | 21 / 47 / 62 | 78 |
| batched step: previous result to next request (no model turn) | 386 | 115 / 341 / 396 | 435 |
| resume (socket open to session.ready + replay) | 217 | 4484 / 4934 / 4988 | 5001 |
| session start (connect to session.ready) | 960 | 4327 / 4898 / 4989 | 5034 |
| session stop (user.stop to socket closed) | 727 | 146 / 230 / 279 | 293 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 602 |
| client to server messages / s | 303 |
| media frames to client / s | 205 |
| UI actions executed (aggregate / min) | 2735 (4342/min) |
| UI actions / min per session (p50 / p95) | 173 / 298 |
| process CPU (user + system) | 31.9 s + 3.8 s = 95 % of one core |
| event-loop lag p50 / p99 / max / mean | 21.3 / 72.1 / 112.2 / 23.5 ms |
| RSS start / peak / end | 179 / 193 / 193 MB |
| heap start / peak / after drain + GC | 39 / 84 / 43 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 49.

Gateway counters: connections_total=1188, sessions_started_total=750, sessions_resumed_total=220, messages_in_total=12348, messages_out_total=23250, media_frames_in_total=8810, media_frames_out_total=7828, tasks_success=679, tasks_aborted=47, sessions_ended_total{reason="replaced"}=23, sessions_ended_total{reason="user_stop"}=716

Failures (first 10):

- u177 enterprise-04 voice: start_failed (SimClientError: handshake timed out)
- u178 enterprise-09 voice +barge: start_failed (SimClientError: handshake timed out)
- u179 enterprise-03 voice: start_failed (SimClientError: handshake timed out)
- u180 enterprise-09 text: start_failed (SimClientError: handshake timed out)
- u24 insurance-11 voice: start_failed (SimClientError: handshake timed out)
- u181 accessibility-03 voice +drop: start_failed (SimClientError: handshake timed out)
- u182 insurance-09 text +drop: start_failed (SimClientError: handshake timed out)
- u183 accessibility-02 text +barge: start_failed (SimClientError: handshake timed out)
- u184 enterprise-04 voice +drop: start_failed (SimClientError: handshake timed out)
- u185 office-07 text: start_failed (SimClientError: handshake timed out)

## 400 concurrent clients

Run: 36.2 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 2215 (3666.7/min) |
| tasks with correct outcome | 590 (26.6 %) |
| clean tasks correct | 335 / 1225 |
| tasks with drop or barge-in correct | 255 / 990 |
| failure kinds | start_failed 1579, timeout 46, exception 46, checks 45, stop_failed 46 |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 2974 of 3615 / 4403 |
| sessions still live after drain | 79 |
| peak concurrent active sessions | 49 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 296 | 291 / 3777 / 5314 | 5390 |
|   of which gateway overhead | 296 | 38 / 3450 / 5092 | 5191 |
| typed instruction to first action.request | 275 | 311 / 4319 / 5467 | 5606 |
|   of which gateway overhead | 275 | 59 / 4083 / 5247 | 5419 |
| action.result to next action.request (NFR-02) | 1237 | 284 / 409 / 478 | 608 |
|   of which gateway overhead | 1237 | 45 / 113 / 212 | 298 |
|     before the planner is called | 1237 | 22 / 66 / 178 | 255 |
|     after the planner's last token | 1237 | 21 / 50 / 75 | 92 |
| batched step: previous result to next request (no model turn) | 311 | 123 / 348 / 394 | 433 |
| resume (socket open to session.ready + replay) | 163 | 4240 / 4890 / 4998 | 5001 |
| session start (connect to session.ready) | 2215 | 0 / 4854 / 5000 | 5040 |
| session stop (user.stop to socket closed) | 636 | 121 / 229 / 262 | 319 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 535 |
| client to server messages / s | 266 |
| media frames to client / s | 176 |
| UI actions executed (aggregate / min) | 2298 (3804/min) |
| UI actions / min per session (p50 / p95) | 176 / 317 |
| process CPU (user + system) | 31.0 s + 3.7 s = 96 % of one core |
| event-loop lag p50 / p99 / max / mean | 15.6 / 73.6 / 110.7 / 20.0 ms |
| RSS start / peak / end | 191 / 222 / 222 MB |
| heap start / peak / after drain + GC | 42 / 108 / 53 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 55.

Gateway counters: connections_total=2424, sessions_started_total=808, sessions_resumed_total=175, messages_in_total=10359, messages_out_total=20076, media_frames_in_total=8133, media_frames_out_total=6438, tasks_success=559, tasks_aborted=66, sessions_ended_total{reason="error"}=1, sessions_ended_total{reason="replaced"}=138, sessions_ended_total{reason="user_stop"}=590

Failures (first 10):

- u167 insurance-11 text +drop: start_failed (SimClientError: handshake timed out)
- u168 insurance-11 text +drop: start_failed (SimClientError: handshake timed out)
- u169 office-03 text +drop: start_failed (SimClientError: handshake timed out)
- u170 accessibility-03 voice: start_failed (SimClientError: handshake timed out)
- u171 insurance-06 text: start_failed (SimClientError: handshake timed out)
- u172 accessibility-05 text: start_failed (SimClientError: handshake timed out)
- u173 insurance-05 text: start_failed (SimClientError: handshake timed out)
- u174 accessibility-05 voice +drop: start_failed (SimClientError: handshake timed out)
- u175 insurance-12 text: start_failed (SimClientError: handshake timed out)
- u176 accessibility-08 text +drop: start_failed (SimClientError: handshake timed out)
