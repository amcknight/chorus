# chorus

Hands-free multi-Claude orchestration. One hub, many `claude` instances, any client.

Status: Phase 1 — terminal client only. See `docs/superpowers/plans/`.

## Quickstart (Windows)

```powershell
npm install
npm run hub          # in one terminal
npm run wrapper -- --name=test --repo=C:\path\to\some\repo   # in another, in a real repo
npm run tui          # in a third
```
