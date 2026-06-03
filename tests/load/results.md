# k6 WebSocket Load Test Results

Status for this workspace: not executed here because `k6` is not installed on the local machine.

Command:

```bash
k6 run tests/load/ws-collab.js
```

Acceptance target:

| Metric | Target |
| --- | --- |
| Concurrent WebSocket clients | 500 users on one document |
| WebSocket p95 connect time | < 300 ms |
| Check pass rate | > 95% |
| Reconnect/resync | < 2 seconds |

The script exercises authenticated WebSocket upgrades, one shared document room, and heartbeat stability. Extend it with a generated Yjs binary update fixture when measuring update fan-out latency under write-heavy load.
