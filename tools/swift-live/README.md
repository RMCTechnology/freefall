# swift-live

Runs the real Swift client core (`apps/macos`, product `FreefallCore`: protocol mirror, media frames,
`SessionClient`, `SessionController`) against the real gateway (`services/gateway`) started in-process
with mock planner / STT / TTS.

```
pnpm --filter @freefall/swift-live test                      # everything
pnpm --filter @freefall/swift-live test -- --filter typed,audio
pnpm --filter @freefall/swift-live serve                     # servers only; prints the `swift run` command
```

`src/run.ts` starts the gateway and a loopback control server (`src/harness.ts`), builds and runs the
`SwiftLive` executable and exits with its exit code. Without a `swift` toolchain the run is skipped
(exit 0) unless `SWIFT_LIVE_REQUIRED=1`.

The Swift side uses fakes only at the edges: the accessibility reader and the action executor are backed
by the eval `SimDesktop` living in the Node process (through the control server), so every executed
action and every screen the gateway plans from is checked by the benchmark task's own success checks.
The Node side also validates every client frame against `packages/protocol` and fails the scenario if
the gateway would have stripped a field; the Swift side fails if a server frame does not decode or loses
a field when re-encoded.

## Scenarios

| name | covers |
| --- | --- |
| `typed` | handshake, typed instruction, actions, results, settle, countdown approval, stop / `session.ended` |
| `deny` | confirmation denied |
| `takeover` | user takeover halts actions, `user.resume` continues |
| `reconnect` | socket dropped mid-task and while idle; resume with `resumeToken` / `lastSeq` within 2 s |
| `outage` | gateway unreachable for 600 ms, retries, offline work replayed exactly once |
| `confirm-drop` | socket dropped during a confirmation countdown |
| `teach` | `mode.set`, overlays, teaching task |
| `lifecycle` | refused handshakes, `locale.set`, mute, recipes, refused resume, server-side end |
| `audio` | AUDIO_IN frames sent, AUDIO_OUT TTS frames received and decoded |

## Environment

- `FREEFALL_LIVE_TRANSPORT=posix|urlsession` - WebSocket transport. Default: `posix` on Linux,
  `urlsession` elsewhere.
- `FREEFALL_LIVE_VERBOSE=1` (`2` for every frame) - dump the event log of each scenario.
- `SWIFT_LIVE_FILTER=a,b` - same as `--filter`.

## Linux and URLSession

`URLSessionWebSocketTransport` (the production transport) cannot be used on a stock Linux machine:

1. Ubuntu's libcurl is built without the `ws` / `wss` protocols, so `URLSessionWebSocketTask` fails with
   `NSURLErrorDomain -1002`. `Sources/SwiftLive/PosixWebSocketTransport.swift` is a small test-only
   RFC 6455 client that stands in for it; everything above the transport is the production code.
2. With a libcurl that has WebSocket support (`LD_LIBRARY_PATH=<dir> FREEFALL_LIVE_TRANSPORT=urlsession`),
   swift-corelibs-foundation 6.0.3 usually drops a text frame that is immediately followed by a close
   frame (`receive()` fails with -1005 instead). The scenarios then run with the checks on those last
   messages relaxed (a fatal handshake `error`, `session.ended`), and say so in their output.

On macOS the default is the production transport with no relaxed checks; that configuration has not been
run yet.
