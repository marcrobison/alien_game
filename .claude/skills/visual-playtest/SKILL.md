---
name: visual-playtest
description: Test changes to this game visually, the way the user would play it, in the browser preview. Use after any gameplay, visual, HUD, boss, world or multiplayer change, before reporting it done, and whenever asked to test or check something.
---

# Visual playtest

The user's standing rule: **always test visually, like a player would.** Numbers from stepping the simulation in code are not a test on their own. The user judges the game by looking at it and playing it, so a change isn't "tested" until you have watched it happen on screen.

## Setup
1. The dev server: `python3 tools/devserver.py` (port 8173). If http://localhost:8173 refuses, start it in the background with the longest timeout (`run_in_background`, `timeout: 7200000`). This is the one shell command the user has allowed for testing.
2. Open the preview on the dev-server port (`preview_open` with `target: {kind: 'environment-port', port: 8173, path: '/?nolock&wave=N'}`). **Always include `?nolock`**: without it, clicking Start or the game grabs the pointer lock, which captures the user's real mouse cursor while they're working in their editor. With it the game never locks the mouse and never auto-pauses (mouse look becomes drag-to-look), and it's **silent** (`?nolock` implies `?mute`): tests must never play sound at the user. `?wave=N` jumps to wave N. Boss waves: 2 Tidecaller, 4 Rustmother, 6 Undertow, 8 Choir, 10 Overcast, 12 Warden.
3. **Make sure the game is actually rendering.** The preview only gets animation frames while its pane is on screen. Check `G.time` advances (`(await import('/src/state.js')).G`). If it doesn't, **stop and ask the user to bring the preview pane on screen.** Don't fall back to stepping `G.enemies.update()` by hand and calling that a test.

## Playing
- Start the way a player does: click `#startBtn` (safe only with `?nolock` in the URL; never click the game on a URL without it). A boss intro waits for Space ("SPACE / CLICK to skip"): press Space rather than clicking. If you ever see "PAUSED", the URL lacks `?nolock`: reload with it instead of clicking to resume.
- Prefer real input over pokes: `preview_act` key presses and clicks (Q opens the dial, digits pick an alien, click slams it, Space jumps, Shift, E, F, R, M for the minimap). Use `preview_evaluate` only for setup that playing would take minutes to reach: keeping the player alive while watching, teleporting next to the thing under test, forcing a rare random move. Say so when you do.
- Put the camera where a player would see the thing (set `G.camYaw`/`G.camPitch` toward it) and take screenshots (`preview_snapshot` with `includeImage: true`) **while it is happening**: mid-attack, mid-animation, with the HUD showing. Take more than one moment for anything that moves (before, during and after).
- Watch for what a player would notice: things passing through walls or each other, popping, jitter, freezes, parts left hanging, unreadable telegraphs, HUD overlap, a red-tinted or blown-out screen, low frame rate (ask `G` or watch it), console errors.
- Test the feel too: can a player actually dodge it, reach it, read it? If something is too hard or too punishing for the Kid or a given alien, say so.

## Reporting
- Show the user the key screenshots (embed them) and say what you saw, not only what the numbers said.
- Be explicit about anything you could not see on screen (e.g. multiplayer, the frame rate on their machine) and what stood in for it.
- Close the preview tabs you opened.
