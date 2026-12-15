# A paired node follows its satellite to a new LAN address

Agreed with Shaun on 2026-12-15. Branch `feat/node-follow` off `main` (v0.11.2).

## The ask (verbatim)

> "i moved to another wifi on a different lan, and i wanted to do two things:
>
> 1) i am not seemingly able to see the claude status info on my libre? why is that? i'd
> love if, once a satellite is paired, the tablet + satellite can find each other on the
> lan without issue"

Choice through a multiple-choice question ("When a paired satellite proves itself at a new
LAN address, when should the tablet switch to that address?"): **"Only if the old one
fails"**. Rationale: TBD.

## What happened

The home stores a paired node's URL at pairing time (`settings.nodes`, token in secrets).
On the new LAN (10.0.0.0/24) the K88 heard libre's discovery broadcast from `10.0.0.202`,
listed it as discovered and `paired: true`, and `on_packet` called `mark_seen("libre")`,
so `GET /api/nodes` said libre was **online**, while every request still went to the
stored `http://192.168.0.203:8090` and failed. Fixed by hand by re-pairing.

## Design

1. **Proof without the token.** A new satellite route, `POST /api/node/prove`
   `{"nonce": <32+ random hex chars from the home>}` → `{"node": <name>, "mac":
   hex(HMAC-SHA256(node token, "deckwall-node-prove|" + name + "|" + nonce))}`. Open (no
   token needed: it reveals nothing without the token; rate-limit it like logins or keep
   it cheap). The home computes the same HMAC with its stored token and compares with
   `hmac.compare_digest`. The token is never sent to a discovered address (DECISIONS:
   "a spoofed discovery packet must not harvest tokens").
   (Naming rule: the HMAC label is a wire string; keep it neutral if the naming rule
   requires, e.g. `"node-prove|"`, and record the choice.)
2. **When to switch** (Shaun: only if the old one fails): when a paired node is
   discovered at a URL different from its stored one, and the stored URL is currently
   **unreachable** (the node is offline by the existing online check, or a fresh health
   check of the stored URL fails), the home proves the announced URL. On success it
   updates the stored URL (same write path as pairing, token unchanged), marks the node
   online, emits an event (`node.moved`, `{name, from, to}`) and logs it. On failure it
   logs (rate-limited) and changes nothing. One attempt per (node, url) at a time, and a
   backoff so a hostile announcer can't make the home spin.
3. **Online status is honest.** A discovery packet no longer marks a paired node online
   unless it came from the node's stored host and port; online comes from the existing
   checks against the stored URL.
4. **Mixed versions.** A satellite without `/api/node/prove` (404) is never switched;
   the home logs once that it needs updating, and manual re-pair still works.
5. **Scope.** LAN broadcast only. A node on another network (the work laptop through a
   tunnel) is out of scope.

## Testing

Unit: HMAC route (right/wrong token, bad nonce, no token set → refuse), home-side
verifier, switch policy (old reachable → no switch; old unreachable + good proof →
switch + event; bad proof → no switch; 404 → no switch; backoff), honest online marking.
An integration test with a real home + satellite process: re-point the stored URL to a
dead port, send a discovery packet from the satellite's real address, see the URL updated.

## YMGNI

| Item | Cost now | Saved later | Likely? | Call |
|---|---|---|---|---|
| `node.moved` event (a webhook or toast can react) | tiny | small | medium | **in** |
| Satellite-side tracking of the home's address | medium | small (home pulls; links come from the home) | low | out |
| Several stored URLs per node (wired + Wi-Fi + tunnel) | medium | medium | low–medium | out |
