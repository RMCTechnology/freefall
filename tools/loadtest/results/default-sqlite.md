## Summary by concurrency

| clients | tasks ok / total | voice first action p50 / p95 (ms) | gateway overhead p50 / p95 (ms) | action to next p50 / p95 (ms) | overhead p50 / p95 (ms) | CPU (% of 1 core) | loop lag p99 / max (ms) | RSS peak (MB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 258 / 258 | 175 / 205 | 6 / 20 | 175 / 214 | 6 / 29 | 46 | 24.5 / 71.3 | 155 |
| 50 | 718 / 718 | 267 / 626 | 34 / 411 | 264 / 351 | 35 / 106 | 96 | 66.6 / 121.0 | 177 |
| 100 | 762 / 762 | 293 / 2309 | 42 / 2082 | 285 / 369 | 43 / 97 | 98 | 70.9 / 89.9 | 186 |
| 200 | 775 / 946 | 279 / 4214 | 40 / 4001 | 279 / 383 | 42 / 115 | 98 | 68.4 / 134.8 | 203 |
| 400 | 664 / 2190 | 281 / 3096 | 39 / 2903 | 275 / 376 | 42 / 106 | 100 | 68.4 / 82.5 | 233 |

## 10 concurrent clients

Run: 31.0 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 258 (498.8/min) |
| tasks with correct outcome | 258 (100.0 %) |
| clean tasks correct | 145 / 145 |
| tasks with drop or barge-in correct | 113 / 113 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 1271 of 1513 / 1869 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 10 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 115 | 175 / 205 / 356 | 415 |
|   of which gateway overhead | 115 | 6 / 20 / 184 | 225 |
| typed instruction to first action.request | 119 | 174 / 198 / 335 | 341 |
|   of which gateway overhead | 119 | 5 / 19 / 167 | 174 |
| action.result to next action.request (NFR-02) | 509 | 175 / 214 / 229 | 267 |
|   of which gateway overhead | 509 | 6 / 29 / 60 | 96 |
|     before the planner is called | 509 | 2 / 19 / 57 | 94 |
|     after the planner's last token | 509 | 3 / 7 / 10 | 29 |
| batched step: previous result to next request (no model turn) | 92 | 26 / 180 / 187 | 193 |
| resume (socket open to session.ready + replay) | 82 | 4 / 10 / 16 | 27 |
| session start (connect to session.ready) | 258 | 5 / 16 / 25 | 37 |
| session stop (user.stop to socket closed) | 258 | 4 / 17 / 39 | 55 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 259 |
| client to server messages / s | 126 |
| media frames to client / s | 90 |
| UI actions executed (aggregate / min) | 943 (1823/min) |
| UI actions / min per session (p50 / p95) | 315 / 550 |
| process CPU (user + system) | 12.7 s + 1.5 s = 46 % of one core |
| event-loop lag p50 / p99 / max / mean | 0.4 / 24.5 / 71.3 / 1.5 ms |
| RSS start / peak / end | 137 / 155 / 155 MB |
| heap start / peak / after drain + GC | 33 / 58 / 35 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 24.

Gateway counters: connections_total=340, sessions_started_total=258, sessions_resumed_total=82, messages_in_total=4232, messages_out_total=8210, media_frames_in_total=3064, media_frames_out_total=2789, tasks_success=243, tasks_aborted=18, sessions_ended_total{reason="user_stop"}=258

Gateway warn/error log events: warn telemetry.rejected x3693 (count=2)

## 50 concurrent clients

Run: 32.6 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 718 (1320.8/min) |
| tasks with correct outcome | 718 (100.0 %) |
| clean tasks correct | 400 / 400 |
| tasks with drop or barge-in correct | 318 / 318 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 3482 of 4162 / 5218 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 48 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 322 | 267 / 626 / 864 | 1236 |
|   of which gateway overhead | 322 | 34 / 411 / 637 | 965 |
| typed instruction to first action.request | 332 | 273 / 576 / 864 | 1205 |
|   of which gateway overhead | 332 | 43 / 331 / 643 | 1007 |
| action.result to next action.request (NFR-02) | 1438 | 264 / 351 / 424 | 539 |
|   of which gateway overhead | 1438 | 35 / 106 / 186 | 271 |
|     before the planner is called | 1438 | 17 / 77 / 161 | 242 |
|     after the planner's last token | 1438 | 16 / 40 / 56 | 80 |
| batched step: previous result to next request (no model turn) | 345 | 96 / 304 / 349 | 388 |
| resume (socket open to session.ready + replay) | 221 | 180 / 356 / 503 | 612 |
| session start (connect to session.ready) | 718 | 185 / 359 / 542 | 604 |
| session stop (user.stop to socket closed) | 718 | 112 / 178 / 209 | 250 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 694 |
| client to server messages / s | 347 |
| media frames to client / s | 235 |
| UI actions executed (aggregate / min) | 2700 (4967/min) |
| UI actions / min per session (p50 / p95) | 198 / 322 |
| process CPU (user + system) | 28.4 s + 3.1 s = 96 % of one core |
| event-loop lag p50 / p99 / max / mean | 15.9 / 66.6 / 121.0 / 19.0 ms |
| RSS start / peak / end | 154 / 177 / 176 MB |
| heap start / peak / after drain + GC | 35 / 69 / 37 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 64.

Gateway counters: connections_total=939, sessions_started_total=718, sessions_resumed_total=221, messages_in_total=12203, messages_out_total=23048, media_frames_in_total=8956, media_frames_out_total=7720, tasks_success=679, tasks_aborted=42, sessions_ended_total{reason="user_stop"}=718

Gateway warn/error log events: warn telemetry.rejected x10485 (count=2)

## 100 concurrent clients

Run: 34.1 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 762 (1340.2/min) |
| tasks with correct outcome | 762 (100.0 %) |
| clean tasks correct | 440 / 440 |
| tasks with drop or barge-in correct | 322 / 322 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 3707 of 4460 / 5499 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 53 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 353 | 293 / 2309 / 2594 | 2718 |
|   of which gateway overhead | 353 | 42 / 2082 / 2337 | 2518 |
| typed instruction to first action.request | 353 | 293 / 1268 / 2488 | 2700 |
|   of which gateway overhead | 353 | 51 / 1058 / 2236 | 2422 |
| action.result to next action.request (NFR-02) | 1573 | 285 / 369 / 446 | 517 |
|   of which gateway overhead | 1573 | 43 / 97 / 180 | 249 |
|     before the planner is called | 1573 | 20 / 61 / 157 | 237 |
|     after the planner's last token | 1573 | 19 / 47 / 61 | 110 |
| batched step: previous result to next request (no model turn) | 445 | 115 / 328 / 354 | 387 |
| resume (socket open to session.ready + replay) | 215 | 1702 / 1965 / 2094 | 2140 |
| session start (connect to session.ready) | 762 | 1721 / 1978 / 2099 | 2246 |
| session stop (user.stop to socket closed) | 762 | 135 / 210 / 236 | 246 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 712 |
| client to server messages / s | 360 |
| media frames to client / s | 239 |
| UI actions executed (aggregate / min) | 2957 (5201/min) |
| UI actions / min per session (p50 / p95) | 182 / 305 |
| process CPU (user + system) | 30.1 s + 3.3 s = 98 % of one core |
| event-loop lag p50 / p99 / max / mean | 19.7 / 70.9 / 89.9 / 22.0 ms |
| RSS start / peak / end | 175 / 186 / 185 MB |
| heap start / peak / after drain + GC | 37 / 79 / 39 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 56.

Gateway counters: connections_total=977, sessions_started_total=762, sessions_resumed_total=215, messages_in_total=13202, messages_out_total=24768, media_frames_in_total=9445, media_frames_out_total=8204, tasks_success=718, tasks_aborted=49, sessions_ended_total{reason="user_stop"}=762

Gateway warn/error log events: warn telemetry.rejected x11423 (count=2)

## 200 concurrent clients

Run: 37.5 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 946 (1514.9/min) |
| tasks with correct outcome | 775 (81.9 %) |
| clean tasks correct | 426 / 509 |
| tasks with drop or barge-in correct | 349 / 437 |
| failure kinds | start_failed 152, timeout 19, exception 19, checks 18, stop_failed 19 |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 3844 of 4611 / 5706 |
| sessions still live after drain | 21 |
| peak concurrent active sessions | 52 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 361 | 279 / 4214 / 5526 | 5702 |
|   of which gateway overhead | 361 | 40 / 4001 / 5307 | 5408 |
| typed instruction to first action.request | 372 | 292 / 530 / 5293 | 5450 |
|   of which gateway overhead | 372 | 51 / 262 / 5078 | 5242 |
| action.result to next action.request (NFR-02) | 1594 | 279 / 383 / 456 | 531 |
|   of which gateway overhead | 1594 | 42 / 115 / 195 | 284 |
|     before the planner is called | 1594 | 20 / 63 / 165 | 255 |
|     after the planner's last token | 1594 | 20 / 49 / 71 | 102 |
| batched step: previous result to next request (no model turn) | 409 | 106 / 349 / 386 | 431 |
| resume (socket open to session.ready + replay) | 230 | 4539 / 4971 / 5017 | 5058 |
| session start (connect to session.ready) | 946 | 4376 / 4955 / 5002 | 5026 |
| session stop (user.stop to socket closed) | 794 | 129 / 199 / 234 | 299 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 670 |
| client to server messages / s | 336 |
| media frames to client / s | 226 |
| UI actions executed (aggregate / min) | 2997 (4799/min) |
| UI actions / min per session (p50 / p95) | 177 / 300 |
| process CPU (user + system) | 33.2 s + 3.6 s = 98 % of one core |
| event-loop lag p50 / p99 / max / mean | 18.5 / 68.4 / 134.8 / 21.3 ms |
| RSS start / peak / end | 184 / 203 / 201 MB |
| heap start / peak / after drain + GC | 39 / 93 / 44 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 57.

Gateway counters: connections_total=1195, sessions_started_total=852, sessions_resumed_total=238, messages_in_total=13524, messages_out_total=25673, media_frames_in_total=9861, media_frames_out_total=8549, tasks_success=727, tasks_aborted=65, sessions_ended_total{reason="replaced"}=56, sessions_ended_total{reason="user_stop"}=775

Gateway warn/error log events: warn telemetry.rejected x11627 (count=2)

Failures (first 10):

- u199 enterprise-08 voice +drop: start_failed (SimClientError: handshake timed out)
- u23 accessibility-02 voice: start_failed (SimClientError: handshake timed out)
- u7 insurance-11 voice +drop: start_failed (SimClientError: handshake timed out)
- u31 insurance-09 voice +drop: start_failed (SimClientError: handshake timed out)
- u72 accessibility-08 voice +drop: timeout,exception,checks,stop_failed (handshake timed out; disturbance: handshake timed out; sarı dikdörtgen silindi | diğer şekiller duruyor; ended none)
- u48 accessibility-08 voice: start_failed (SimClientError: handshake timed out)
- u47 accessibility-03 voice +drop: start_failed (SimClientError: handshake timed out)
- u11 accessibility-07 voice: start_failed (SimClientError: handshake timed out)
- u19 office-09 voice: start_failed (SimClientError: handshake timed out)
- u26 enterprise-04 text +drop: start_failed (SimClientError: handshake timed out)

## 400 concurrent clients

Run: 36.4 s wall, planner TTFT 150 ms + 8 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 2190 (3612.7/min) |
| tasks with correct outcome | 664 (30.3 %) |
| clean tasks correct | 366 / 1205 |
| tasks with drop or barge-in correct | 298 / 985 |
| failure kinds | start_failed 1489, timeout 37, exception 37, checks 36, stop_failed 37 |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 3294 of 4003 / 4923 |
| sessions still live after drain | 78 |
| peak concurrent active sessions | 53 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 333 | 281 / 3096 / 5248 | 5526 |
|   of which gateway overhead | 333 | 39 / 2903 / 5029 | 5289 |
| typed instruction to first action.request | 309 | 293 / 3835 / 5299 | 5698 |
|   of which gateway overhead | 309 | 53 / 3593 / 5063 | 5492 |
| action.result to next action.request (NFR-02) | 1359 | 275 / 376 / 471 | 533 |
|   of which gateway overhead | 1359 | 42 / 106 / 199 | 282 |
|     before the planner is called | 1359 | 19 / 60 / 176 | 233 |
|     after the planner's last token | 1359 | 19 / 48 / 64 | 94 |
| batched step: previous result to next request (no model turn) | 308 | 117 / 347 / 369 | 384 |
| resume (socket open to session.ready + replay) | 188 | 4324 / 4954 / 5002 | 5007 |
| session start (connect to session.ready) | 2190 | 0 / 4951 / 5002 | 5034 |
| session stop (user.stop to socket closed) | 701 | 117 / 215 / 244 | 279 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 594 |
| client to server messages / s | 292 |
| media frames to client / s | 197 |
| UI actions executed (aggregate / min) | 2507 (4136/min) |
| UI actions / min per session (p50 / p95) | 181 / 320 |
| process CPU (user + system) | 33.3 s + 3.2 s = 100 % of one core |
| event-loop lag p50 / p99 / max / mean | 15.0 / 68.4 / 82.5 / 18.6 ms |
| RSS start / peak / end | 199 / 233 / 233 MB |
| heap start / peak / after drain + GC | 44 / 122 / 51 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 50.

Gateway counters: connections_total=2415, sessions_started_total=880, sessions_resumed_total=191, messages_in_total=11400, messages_out_total=22254, media_frames_in_total=9085, media_frames_out_total=7206, tasks_success=621, tasks_aborted=65, sessions_ended_total{reason="error"}=4, sessions_ended_total{reason="replaced"}=135, sessions_ended_total{reason="user_stop"}=664

Gateway warn/error log events: warn telemetry.rejected x9786 (count=2)

Failures (first 10):

- u160 insurance-12 voice: start_failed (SimClientError: handshake timed out)
- u161 insurance-12 text +drop: start_failed (SimClientError: handshake timed out)
- u162 office-10 text +drop: start_failed (SimClientError: handshake timed out)
- u163 office-09 voice: start_failed (SimClientError: handshake timed out)
- u21 office-10 voice +drop +barge: timeout,exception,checks,stop_failed (handshake timed out; disturbance: handshake timed out; etkinlik oluşturuldu | yarın 14:00–15:00; ended none)
- u164 insurance-02 voice: start_failed (SimClientError: handshake timed out)
- u165 enterprise-08 text +drop +barge: start_failed (SimClientError: handshake timed out)
- u166 enterprise-01 voice +drop: start_failed (SimClientError: handshake timed out)
- u167 insurance-11 text +drop: start_failed (SimClientError: handshake timed out)
- u168 insurance-11 text +drop: start_failed (SimClientError: handshake timed out)
