# @freefall/loadtest

Load and latency test for the realtime gateway (`services/gateway`). It starts the real gateway in-process with mock models (via `@freefall/sim-client`'s `startLocalGateway`) and runs N concurrent simulated clients (`openTaskSession` with the eval benchmark tasks) in a loop. Results and conclusions: [REPORT.md](REPORT.md).

```sh
# All levels, 30 s each, JSON and markdown output (needs --expose-gc for the post-run heap figure)
node --expose-gc --import tsx tools/loadtest/src/cli.ts --levels 10,50,100,200 --duration 30 \
  --json /tmp/loadtest.json --md /tmp/loadtest.md

pnpm --filter @freefall/loadtest loadtest -- --levels 10,50 --duration 20     # same, through pnpm (no gc)

# Overhead-only: no simulated model or client latency
node --expose-gc --import tsx tools/loadtest/src/cli.ts --levels 1,10,50 --fast

# CPU profile of one level, with a breakdown by package
node --expose-gc --cpu-prof --cpu-prof-dir /tmp/prof --import tsx tools/loadtest/src/cli.ts --levels 100 --duration 30 --warmup 0
pnpm exec tsx tools/loadtest/src/profile-summary.ts /tmp/prof/*.cpuprofile
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--levels` | `10,50,100,200` | Concurrent clients per level; each level gets a fresh gateway |
| `--duration` | `30` | Seconds during which clients start new tasks (in-flight tasks then finish) |
| `--ttft`, `--inter-token` | `150`, `8` | Mock planner first-token latency and per-token latency (ms) |
| `--fast` | off | Planner and simulated Mac latencies all 0 (isolates gateway overhead and per-session action rate) |
| `--voice` | `0.5` | Share of tasks spoken (synthetic audio plus scripted STT); the rest typed |
| `--drop` | `0.3` | Share of tasks with a connection drop and `session.resume` mid-task |
| `--barge` | `0.2` | Share of tasks with a barge-in (the instruction repeated while the agent works) |
| `--tasks` | all autonomous | Comma-separated benchmark task ids |
| `--no-scan` | off | Skip the cross-session marker scans of prompts and received messages (less harness CPU) |
| `--seed` | `1` | Seed of the behaviour mix |
| `--warmup` | `5` | Seconds of 5-client warm-up before the first level |

## What is measured

Every simulated user opens one gateway session per task (own user id, own scripted STT and own planner script), instructs it by voice or by typing, optionally drops the connection and resumes, optionally barges in, waits for the outcome, checks the task's success criteria and stops the session.

- **Latency** is stamped on the client side (send and receive times of the wire messages) and on the planner side (when the gateway asked the mock model and when its last token was produced). *Gateway overhead* = measured time minus the mock model's own streaming time after the trigger. The trigger is `audio.control vad.end` or `text.input` (first action) or the client's `action.result` (next action). Samples that span a scripted `request_frames` turn (the agent then waits up to 1.5 s for a snapshot the client does not resend) and samples that span a drop or barge-in are excluded and counted.
- **Resources**: `process.cpuUsage`, `process.memoryUsage` (250 ms sampler), `monitorEventLoopDelay` (10 ms resolution, the resolution is subtracted), gateway counters from `gateway.services.metrics`.
- **Correctness**: the task's own success checks, no unwanted irreversible effect, no `error` message, exactly one terminal `action.result` per `action.request`, session ended by the client's `user.stop`.
- **Isolation**: every instruction and every `done` summary carries a per-session marker (`LTMK-<user>-<n>`). Each planner prompt must contain only its own session's marker, every message a client receives must carry its own session id and only its own marker.

## Limits (read before trusting the numbers)

- Gateway, mock models and all simulated clients (WebSocket, simulated desktops, scripted policies, marker scans) share one Node process and one event loop. Client work is therefore included in CPU, event-loop lag and in latencies seen by the clients; the gateway's share is estimated from a CPU profile (`profile-summary.ts`). On a real deployment the clients are on other machines.
- Loopback WebSockets: no TLS, no network latency, no packet loss.
- The mock planner is a scripted policy; real model time, STT time and TTS time are not measured. STT is scripted: the transcript is available the moment the stream ends.
- In-memory storage (no SQLite I/O).
