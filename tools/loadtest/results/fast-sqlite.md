## Summary by concurrency

| clients | tasks ok / total | voice first action p50 / p95 (ms) | gateway overhead p50 / p95 (ms) | action to next p50 / p95 (ms) | overhead p50 / p95 (ms) | CPU (% of 1 core) | loop lag p99 / max (ms) | RSS peak (MB) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 62 / 62 | 8 / 14 | 7 / 11 | 6 / 11 | 4 / 8 | 17 | 6.8 / 34.9 | 161 |
| 10 | 463 / 463 | 13 / 30 | 9 / 22 | 12 / 34 | 8 / 26 | 90 | 32.6 / 58.1 | 166 |
| 50 | 542 / 542 | 40 / 70 | 26 / 55 | 50 / 113 | 34 / 88 | 104 | 61.2 / 84.2 | 172 |
| 100 | 586 / 586 | 40 / 70 | 27 / 54 | 51 / 103 | 35 / 85 | 102 | 62.4 / 73.8 | 181 |

## 1 concurrent clients

Run: 20.2 s wall, planner TTFT 0 ms + 0 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 62 (184.0/min) |
| tasks with correct outcome | 62 (100.0 %) |
| clean tasks correct | 40 / 40 |
| tasks with drop or barge-in correct | 22 / 22 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 277 of 358 / 426 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 1 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 36 | 8 / 14 / 15 | 15 |
|   of which gateway overhead | 36 | 7 / 11 / 13 | 13 |
| typed instruction to first action.request | 20 | 5 / 10 / 28 | 32 |
|   of which gateway overhead | 20 | 4 / 8 / 26 | 30 |
| action.result to next action.request (NFR-02) | 143 | 6 / 11 / 14 | 18 |
|   of which gateway overhead | 143 | 4 / 8 / 10 | 16 |
|     before the planner is called | 143 | 1 / 4 / 9 | 14 |
|     after the planner's last token | 143 | 2 / 5 / 6 | 7 |
| batched step: previous result to next request (no model turn) | 0 | - | - |
| resume (socket open to session.ready + replay) | 18 | 3 / 5 / 7 | 7 |
| session start (connect to session.ready) | 62 | 4 / 6 / 7 | 7 |
| session stop (user.stop to socket closed) | 62 | 2 / 6 / 10 | 13 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 97 |
| client to server messages / s | 45 |
| media frames to client / s | 33 |
| UI actions executed (aggregate / min) | 240 (712/min) |
| UI actions / min per session (p50 / p95) | 2766 / 12569 |
| process CPU (user + system) | 3.1 s + 0.3 s = 17 % of one core |
| event-loop lag p50 / p99 / max / mean | 0.2 / 6.8 / 34.9 / 0.5 ms |
| RSS start / peak / end | 157 / 161 / 161 MB |
| heap start / peak / after drain + GC | 34 / 56 / 35 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 6.

Gateway counters: connections_total=80, sessions_started_total=62, sessions_resumed_total=18, messages_in_total=979, messages_out_total=2002, media_frames_in_total=936, media_frames_out_total=661, tasks_success=58, tasks_aborted=10, sessions_ended_total{reason="user_stop"}=62

Gateway warn/error log events: warn telemetry.rejected x895 (count=2)

## 10 concurrent clients

Run: 21.2 s wall, planner TTFT 0 ms + 0 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 463 (1307.5/min) |
| tasks with correct outcome | 463 (100.0 %) |
| clean tasks correct | 263 / 263 |
| tasks with drop or barge-in correct | 200 / 200 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 2110 of 2607 / 3109 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 10 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 213 | 13 / 30 / 45 | 55 |
|   of which gateway overhead | 213 | 9 / 22 / 39 | 53 |
| typed instruction to first action.request | 216 | 12 / 30 / 44 | 63 |
|   of which gateway overhead | 216 | 7 / 19 / 36 | 56 |
| action.result to next action.request (NFR-02) | 1060 | 12 / 34 / 51 | 62 |
|   of which gateway overhead | 1060 | 8 / 26 / 42 | 57 |
|     before the planner is called | 1060 | 4 / 20 / 32 | 48 |
|     after the planner's last token | 1060 | 3 / 8 / 13 | 33 |
| batched step: previous result to next request (no model turn) | 0 | - | - |
| resume (socket open to session.ready + replay) | 146 | 20 / 62 / 84 | 92 |
| session start (connect to session.ready) | 463 | 24 / 71 / 88 | 125 |
| session stop (user.stop to socket closed) | 463 | 21 / 62 / 84 | 102 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 667 |
| client to server messages / s | 321 |
| media frames to client / s | 240 |
| UI actions executed (aggregate / min) | 1786 (5043/min) |
| UI actions / min per session (p50 / p95) | 2130 / 6588 |
| process CPU (user + system) | 17.2 s + 1.8 s = 90 % of one core |
| event-loop lag p50 / p99 / max / mean | 2.8 / 32.6 / 58.1 / 5.0 ms |
| RSS start / peak / end | 159 / 166 / 165 MB |
| heap start / peak / after drain + GC | 35 / 58 / 37 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 34.

Gateway counters: connections_total=609, sessions_started_total=463, sessions_resumed_total=146, messages_in_total=7397, messages_out_total=14480, media_frames_in_total=5571, media_frames_out_total=5121, tasks_success=437, tasks_aborted=103, sessions_ended_total{reason="user_stop"}=463

Gateway warn/error log events: warn telemetry.rejected x6641 (count=2)

## 50 concurrent clients

Run: 21.5 s wall, planner TTFT 0 ms + 0 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 542 (1515.0/min) |
| tasks with correct outcome | 542 (100.0 %) |
| clean tasks correct | 297 / 297 |
| tasks with drop or barge-in correct | 245 / 245 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 2534 of 3081 / 3852 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 23 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 255 | 40 / 70 / 89 | 101 |
|   of which gateway overhead | 255 | 26 / 55 / 65 | 77 |
| typed instruction to first action.request | 244 | 53 / 95 / 110 | 134 |
|   of which gateway overhead | 244 | 34 / 66 / 80 | 105 |
| action.result to next action.request (NFR-02) | 1151 | 50 / 113 / 157 | 212 |
|   of which gateway overhead | 1151 | 34 / 88 / 138 | 191 |
|     before the planner is called | 1151 | 20 / 65 / 123 | 175 |
|     after the planner's last token | 1151 | 12 / 32 / 48 | 70 |
| batched step: previous result to next request (no model turn) | 0 | - | - |
| resume (socket open to session.ready + replay) | 173 | 896 / 1082 / 1160 | 1187 |
| session start (connect to session.ready) | 542 | 881 / 1084 / 1157 | 1191 |
| session stop (user.stop to socket closed) | 542 | 124 / 180 / 206 | 242 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 791 |
| client to server messages / s | 380 |
| media frames to client / s | 274 |
| UI actions executed (aggregate / min) | 2083 (5823/min) |
| UI actions / min per session (p50 / p95) | 583 / 1129 |
| process CPU (user + system) | 20.2 s + 2.1 s = 104 % of one core |
| event-loop lag p50 / p99 / max / mean | 18.0 / 61.2 / 84.2 / 20.4 ms |
| RSS start / peak / end | 163 / 172 / 171 MB |
| heap start / peak / after drain + GC | 37 / 66 / 39 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 43.

Gateway counters: connections_total=715, sessions_started_total=542, sessions_resumed_total=173, messages_in_total=8818, messages_out_total=17268, media_frames_in_total=7095, media_frames_out_total=6049, tasks_success=512, tasks_aborted=79, sessions_ended_total{reason="user_stop"}=542

Gateway warn/error log events: warn telemetry.rejected x7871 (count=2)

## 100 concurrent clients

Run: 23.3 s wall, planner TTFT 0 ms + 0 ms/token, 50% spoken, 30% of tasks with a connection drop, 20% with a barge-in, seed 1, sqlite storage.

| Metric | value |
| --- | ---: |
| tasks completed | 586 (1510.2/min) |
| tasks with correct outcome | 586 (100.0 %) |
| clean tasks correct | 333 / 333 |
| tasks with drop or barge-in correct | 253 / 253 |
| failure kinds | none |
| cross-session leaks (prompts / client messages / orphan planner calls) | 0 / 0 / 0 |
| prompts / messages that carried their own marker (scan sensitivity) | 2698 of 3242 / 4121 |
| sessions still live after drain | 0 |
| peak concurrent active sessions | 24 |

Latency in ms, p50 / p95 / p99. "Overhead" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.

| Latency | n | p50 / p95 / p99 | max |
| --- | ---: | ---: | ---: |
| voice end-of-phrase to first action.request (NFR-01) | 266 | 40 / 70 / 81 | 109 |
|   of which gateway overhead | 266 | 27 / 54 / 66 | 98 |
| typed instruction to first action.request | 280 | 53 / 92 / 107 | 132 |
|   of which gateway overhead | 280 | 34 / 63 / 81 | 107 |
| action.result to next action.request (NFR-02) | 1190 | 51 / 103 / 152 | 195 |
|   of which gateway overhead | 1190 | 35 / 85 / 136 | 182 |
|     before the planner is called | 1190 | 21 / 64 / 120 | 162 |
|     after the planner's last token | 1190 | 13 / 32 / 49 | 61 |
| batched step: previous result to next request (no model turn) | 0 | - | - |
| resume (socket open to session.ready + replay) | 168 | 2368 / 2787 / 2897 | 2912 |
| session start (connect to session.ready) | 586 | 2358 / 2700 / 2946 | 2964 |
| session stop (user.stop to socket closed) | 586 | 120 / 181 / 202 | 230 |

| Throughput and resources | value |
| --- | ---: |
| server to client messages / s | 763 |
| client to server messages / s | 369 |
| media frames to client / s | 277 |
| UI actions executed (aggregate / min) | 2206 (5685/min) |
| UI actions / min per session (p50 / p95) | 601 / 1236 |
| process CPU (user + system) | 21.6 s + 2.2 s = 102 % of one core |
| event-loop lag p50 / p99 / max / mean | 17.0 / 62.4 / 73.8 / 19.1 ms |
| RSS start / peak / end | 169 / 181 / 180 MB |
| heap start / peak / after drain + GC | 39 / 70 / 40 MB |

Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): 40.

Gateway counters: connections_total=754, sessions_started_total=586, sessions_resumed_total=168, messages_in_total=9308, messages_out_total=18109, media_frames_in_total=7086, media_frames_out_total=6574, tasks_success=557, tasks_aborted=87, sessions_ended_total{reason="user_stop"}=586

Gateway warn/error log events: warn telemetry.rejected x8299 (count=2)
