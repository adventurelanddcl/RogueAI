# Rogue AI

A 5-minute story boss raid for a Decentraland World. The factory's AI has gone rogue. You are a
security guard with a rifle. Ride the elevator down to the assembly floor, stop the Rogue AI as it builds a
body out of factory parts, chase it through the wall it smashes open, then take a jet and bring it
down before it levels the factory. Playable solo; the boss and the factory scale with every guard
who joins.

## Run it

```bash
npm install
```

```bash
npm run start
```

`npm run start` opens the desktop Explorer and starts the **Multiplayer Server** next to the preview.
If port 8000 is busy: `npx sdk-commands start --port 8123`. For a second local player see the
`multiplayer-sync` skill (`--multi-instance`, or `--web` for a browser client).

The project pins the auth-server SDK build (`@dcl/sdk@7.33.1-44149226847.commit-7d1c56d`). If
`npm run build` reports that `@dcl/sdk/network` has no `isServer`, `node_modules` holds the stable
SDK instead: run `npm install` again.

Deploying to a World: add `"worldConfiguration": { "name": "<your-name>.dcl.eth" }` to `scene.json`,
then `npm run deploy` (see the `deploy-worlds` skill).

## The story (about 5 minutes)

| Beat | What happens |
| --- | --- |
| Control room | You spawn behind a glass window over the factory floor, where the Rogue AI's bare core drifts between the parts racks. **Dr. Jay** briefs you and points at the lift in the floor right in front of you. Windows in both side walls look out over the island, and the swivel chairs paired up facing each other at the two consoles can be clicked to sit on. Walls and glass stop the third-person camera. |
| Lift | Step onto the lift pad set in the control-room floor to join the squad. After a 10 s countdown (shown on the pad, inside its glowing ring) the pad sinks down its shaft with everyone on it, and a hatch slides shut over the floor opening behind it so nobody else can jump in. At the bottom a doorway leads into the hall: as the assembly cinematic starts the squad is set down just inside it, facing the arena with the lift behind them, and its doors slide shut so nobody can leave the arena. Late arrivals get a reinforcement trip and are let in. Anyone who gets on the pad as its doors close, or makes it down the shaft another way while a raid is on (jumping in behind the departing pad before the hatch shuts, or off its edge), joins the squad and is set down in the hall with it; the join carries the guard's own position, since the server's view of an avatar lags. If the squad is already full (8) they are lifted back up to the control room. Once the assembly is over and the fight starts, the view locks to first person and the cursor locks, so you aim with the mouse. |
| Assembly | The doors open, the squad steps out and the camera pivots around the core, catching each part flying in off its rack behind it as the Rogue AI builds itself from the ground up: the legs, then the body and its chest display, the crane arm and the tractor arm, and last the jaw and head. |
| Stage 1: Walker | Double slams (both arms rise overhead and pound down together, claw and emitter flat on the floor in front of it, inside an orange ring; the blow also sends a single shockwave ring rolling out over the floor, as the stomp does: jump it), a tractor beam (it braces low and fires a widening cone straight out of its emitter dish, level with the floor, to the far wall: anyone in its tapered lane is burned and reeled in, so step out of the lane; it swings after its target while it fires, slower than a sprint, so run across it), a claw grab (a red ring marks where the crane arm strikes; while the arm winds up and chops down, right up to the moment the claw lands, the ring follows you at up to 9 m/s and the Rogue AI turns after it, so standing still or ducking in close under it does not save you, only sprinting clear; caught in it, you are hoisted high and smashed back into the floor; on a phone you are first popped off the floor so the lift takes hold. Everyone else sees a stand-in of the caught player, in their own look, riding the claw exactly as it swings, instead of their avatar as the network delivers it: late, smoothed, and on a phone not lifted at all. It starts once the caught player's client has confirmed the catch through the server (`grabbed`, passed on as `Fx.Grabbed`), which on a phone can come a second or more late. After the slam it stays on the floor until the real avatar has landed on that screen too, so the player is never seen falling twice), power-cell volleys (hurled from the claw, each bursts where it lands except one dud that stays on the floor to be picked up), a lightning burst (with you within 20 m it charges, a pale cone on the floor marking where it will strike, then lightning lashes out from its core and both hands across the cone: get out of it), spider bots that drop out of its belly often and chase you until you shoot them (the first drop of a raid is filmed), and a stomp whose shockwave rings roll across the hall (jump them with Space). The Rogue AI drains the **Power Pylons** to heal: shoot them first. A destroyed pylon breaks apart, leaving its debris on the floor and a grav lift in its place. |
| Stage 2: Roller | The legs fly back to their racks and the wheels and axle bolt on. Faster: charges with no wind-up (it floors it at once, its path lit on the floor ahead of it), coolant spills, saw drones, more spider bots, and the tractor beam and claw grab again. |
| Breakout | Filmed from start to finish: the Rogue AI drains every pylon still standing into a shield; the camera chases it from inside the hall as it charges the north wall and smashes through it, follows it out through the hole onto the airfield, and watches it tear a parked fighter apart, pull it onto its back with lightning as a jet engine, and lift off. Guards on foot are set down beside the parked jets while the camera is on the boss. |
| Stage 3: Air | Walk up to a parked interceptor and press E to fly. Jets can fly anywhere over the sea, but the Rogue AI only attacks guards over the island: out over open water you are safe, and if nobody is near it, it bombs the factory. Your jet has its own hull: when it is destroyed the wreck falls burning, you eject and parachute down (filmed, drifting toward a free jet), and you board another jet to fly again. Flying into the Rogue AI wrecks your jet the same way but deals it 100 damage; if that finishes it off, the victory cinematic follows you down under your parachute with the Rogue AI crashing behind you. The factory now has its own health bar. Stay close and the Rogue AI hunts you with homing missiles, a tracking laser and drones that fly straight into your jet and explode (one bullet or rocket destroys one; they also dive down to zap guards still on foot); fly away (boost outruns it) and it turns on the factory and bombs its glass roof: panes shatter and rain down, roof beams sag and drop, and walls lean and give way as the factory's health falls. |
| Win | The Rogue AI falls out of the sky and crashes as a wreck, the storm clears to dawn, results and rewards. |
| Lose | All guards out, or the factory's health reaches zero: then it collapses entirely on camera (the glass roof shatters, the beams fall and the walls topple over flat, all but the one under the control room), filmed from the air, and the ending cuts to Dr. Jay crying at the control-room window as the last wall falls behind him. |

Enrage at 5:00 of fighting (attacks faster, +50% damage); 7:40 is a timeout wipe.

### On foot

You hold a rifle once the fight starts (not in the lobby, the ride down or the assembly): in third
person your avatar aims it with a custom upper-body emote, in first person a view model sits in
front of the camera.

| Key | Skill |
| --- | --- |
| Click | Rifle (hitscan; only the AI core, with its shield down, takes extra damage: x2.5). With a power cell in hand, the click throws it |
| E | Back to the rifle. Boards a jet when you stand beside one |
| F | Take a power cell in hand. Thrown at the Rogue AI: 150 damage and an EMP blast that drops the force fields over its AI core for 6 s, so the core can be shot directly (it is never stunned). Thrown at a spider bot: an explosion that wrecks every bot and drone within 4.5 m. Thrown at the floor: it lands intact and stays there (see below) |
| 1 (cell in hand) | Recharge the rifle with the power cell in your hand (1.1 s) |
| 4 (hold, in a downed teammate's ring) | Revive them: 5 s, counted down on the revive button |
| Grav lifts | Rise where a power pylon was destroyed (there are none at the start); they launch you into the air toward the boss |

Any power cell lying on the floor is a lure: spider bots within 30 m go for it instead of you and
blow up on it, destroying the cell. The Rogue AI itself is never fooled and always attacks the guards.

Power cells (the dud from each volley, and those dropped by pylons and drones) are collected just by running over them, no button needed;
there is no real limit on how many you carry (a hidden cap of 100), and the count shows on the power
cell button, as the rifle's power shows on its button. The rifle runs on power: 100 shots a
charge, then it only sputters out a shot about once a second until you recharge it with a cell (F, then 1), so
cells are both your ammunition and your EMP grenades. Other guards see the cell in your hand (your
rifle is put away while you hold it).

Every other guard has a health bar over their head:
one glowing bar, green with the spent part dark, red from 35% down. On foot it sits above
their name tag and shows their HP; in a jet it floats over the jet and shows its hull. Downed guards
show none. HP is kept by each client, so each guard reports their own (`health`, when it changes)
and the server shares it in the roster.

Every shot and throw is passed on to the other guards: the shooter
sends `fire` (where it left the gun and where it ended) and the Multiplayer Server relays it to
everyone as `fired` (at most 14 a second each). Each client draws it from the shooter's rifle, jet or
hand as it shows them: rifle bolts, the jet's gun tracers, rockets that fly and blow up on the boss,
a drone, a wall or the ground, and thrown cells arcing through the air. Only drawn: damage still
comes from the `hit` and `throwChunk` messages.

Going down in stage 1 or 2 plays a short third-person shot: your rifle drops to the floor and, once
you land from the hit, you collapse onto your back, with the Rogue AI looming behind. There are no
lives and no respawn: you lie there in a green ring (REVIVE ME over you, seen by everyone) until a
teammate revives you, watching the fight in third person meanwhile. Standing in the ring brings up a
revive button (PC: under the others, key 4; mobile: beside the bullets button). Holding it puts a
heal box in the reviver's hands instead of the rifle, seen by everyone, and counts 5 s down on the
button. Letting go, pressing E or F (on a phone, the bullets or cell button), or leaving the ring
stops it and the rifle comes back. The server stands you up only once the heal box has been out that
long. Once nobody is left standing (alone, as soon as you go down) the raid is lost and everyone
goes back to the lobby.

### In the air

| Key | Action |
| --- | --- |
| Mouse | Steer: the jet flies toward where the camera looks |
| Click or E (hold) | Guns |
| F | Rocket (70 damage, 2.4 s cooldown) |
| Space (hold) | Boost; speed builds up over the first second and drains the boost meter, which refills when released. Once the meter is empty the boost stops until Space is pressed again (with at least 15% back) |

A destroyed jet respawns in the air over the airfield after 4 s.

### Minimap

During the fight a minimap sits in the top-right corner (`src/client/minimap.tsx`): a square as wide as the island's airspace, centred on the factory's outline, north
up. Beside it, against its left edge, the RAID panel
lists the squad with each guard's damage. The guards in the raid show as their own avatar portraits in a round contour, green for you
and blue for the others; the Rogue AI shows as its glowing core in a red one (`map_core.png`), its
drones in orange ones and its spider bots in yellow ones (`icon-spider.png`), and the power cells lying on the floor in blue ones (`power-cell.png`).
Guards in the lobby never show, and a jet out over the sea is held on the map's edge. On a phone the
map is smaller (160 instead of 230) and the RAID panel stays against its left edge.

The boss's health bar and your own health bar are centred on any screen shape (a fixed offset on the
1920-wide layout centred them only on 16:9 screens); on a phone the boss bar is smaller and your
health bar sits lower. Nothing is written across the middle of the screen: the OBJECTIVE panel at the
top left is the one place the HUD says what is going on - in the lobby, what is going on below (STOP
THE ROGUE AI, A SQUAD IS FIGHTING...) and how to join, and the lift's countdown once you are on it; in
the raid, the stage's objective (in stage 1 it moves on as you do it: "Destroy power cell tower and
collect power cells", then once you have a cell or a tower is down how to use them, worded for the keys on PC
and the buttons on a phone (select a cell, throw it at the robot to drop the AI core's shield or at
the ground to distract the bots, or reload the rifle with it), then nothing once you have used one; in stage 2 "Dodge its
charges" until its first charge is over), the server's notice (OVERCLOCKING...), passing notices (a guard
joined, a cell picked up) and, at the bottom, the latest alert (MISSILE LOCK, GRABBED, AIRBORNE...)
in its own colour while it lasts.

### Action buttons

The action buttons (`src/client/actions.tsx`) are placed for each platform on its own:

- **PC:** a column of slots down the right edge showing what is ready, each with its key on a
  keycap beside it and no names (the art carries the meaning). On foot, top down: F the power cell
  with the count, E the rifle with its power (or the jet beside you, to board), and 1 recharge only while a cell is
  in hand. In a jet: SPACE boost, F rocket and E guns. On foot the rifle fires with the mouse only; in
  a jet the guns fire with the mouse or E.
- **Mobile:** big touch buttons stacked up from the bottom-right corner. On foot, from the bottom
  up: JUMP in the corner, the bullets with the shots left above it (tap to start firing, tap again
  to stop), and the power cell above them (tap to take one in hand, tap again to throw it) with
  RECHARGE beside it on its left while a cell is in hand; beside a jet BOARD takes JUMP's place in the corner. In a
  jet: BOOST, ROCKET, and GUNS, which fire for as long as the button is held.
  The native gamepad buttons are hidden while the scene's are up (they cannot be sized or moved, so
  jump is the scene's own button) and come back outside the fight; the joystick stays on foot and
  goes in a jet.

Button art (the `ART` table in `actions.tsx`, all in `assets/images`): `bullet-button.png`,
`rocket-button.png`, `boost-button.png`, `weapon.png` (rifle), `plane.png` (board the jet),
`power-cell.png`, `reload.png` (recharge) and `revive.png`. Jump is `button-blank.png` with
`ui_jump.png` on it.

### Scaling

Boss HP x(1 + 0.5 per extra guard), factory HP x(1 + 0.25 per extra guard), a thicker breakout
shield, and more power cells, bots, drones and missiles. Guards can join mid-fight through the
reinforcement elevator; the boss grows on the spot.

### Feedback

An objective panel (top left) always says what to do next. Hits flash the screen edge they came from,
a tick confirms every hit you land (higher on the exposed core), and the boss shows its damage:
its AI core floats inside its hollow belly, visible from the front and the back behind blue force fields that an EMP knocks out, it pulls its parts in on arcs of lightning, fires forked lightning into the sky as the sky changes colour, and strikes the hall with it while it roams before the fight, sparks from its shoulders below two thirds of its health, fire and black smoke below a third, and red
eyes while it overclocks.

### Sound

Music follows the story (a calm sci-fi track in the lobby, a driving one from the assembly on), the
hall hums with machinery, and explosions, the elevator doors and motor, the tractor beam, heals,
respawns, hits and the win and game-over jingles all have sound. SOUND: ON/OFF in the corner menu
mutes it. Every boss attack has its own sound (servo wind-ups, metal slams, the diesel rev of a charge,
hissing coolant, saw drones, missiles, bomb whistles, sparks when it is stunned), the walker's
feet stomp and the roller's engine rumbles. Those, the rifle, the jet cannons and rockets, the boss's
roars and jet engine, the tractor beam's hum and your jet's engine are CC0 recordings from Freesound, trimmed and processed for the game; the
rest are free Decentraland Creator Hub assets. Sources: `design/audio-sources.md`.

### Rewards

The results screen ranks the squad's clear S, A, B or C (clear time plus 20 s per down, shared across
the squad) and shows your own damage, accuracy and downs. Victory saves to the Multiplayer Server's Storage: a fastest-clear leaderboard on the records screen
in the control room (each squad's time, then every guard's name one after another) and a total kill
counter. Two emergency screens flank the board, and the six screens
on the control-room desks flash a pulsing red EMERGENCY too (`world.ts`).

Bots and drones keep their distance from each other instead of stacking up, the glider is disabled
in the factory, and player jets wear the colours of the Rogue AI's own jet (`plane-jet-axiom.glb`) with an engine flame like the Rogue AI's own jet, fatter and longer while boosting.

## The island

The scene is 100 x 100 parcels (1600 x 1600 m) of sea. Its edge is hidden in the sky: the fog is always the sky's horizon colour, and a skirt in the water's colour just inside each edge (opaque at the sea, fading out upward) carries the sea on past the end of the water into the haze. The factory and airfield are a 160 x 160 m island in the middle,
raised 2 m so its floor clears the water, with a sandy beach running down into the sea. Every
entity of the island hangs under one root (`Island` in the composite, `islandRoot()` in code), so all
game positions are island coordinates (0..160, y 0 = the island floor). Only the engine's own frame
(player and camera transforms, `movePlayerTo`, player physics, spawn points) is in scene
coordinates: convert with `toScene` / `toIsland` from `src/shared/config.ts`. Moving the island means
changing `ISLAND` there, in `tools/build-composite.mjs`, and the spawn point in `scene.json`.

## Code map

| Path | What |
| --- | --- |
| `src/shared/config.ts` | All tuning: HP, damage, timings, layout (hall, elevator, breach, airfield), the island's place in the scene |
| `src/client/ocean.ts` | The sea: one Creator Hub `water_plane` smart item stretched over the whole scene |
| `src/shared/schemas.ts` | Server-only synced state (raid, boss, roster, elevator, factory, jets, pylons, minions, records) |
| `src/shared/messages.ts` | Client intent messages, server fx events, and the shot relay (`fire` / `fired`) |
| `src/shared/math.ts` | Deterministic boss and minion motion shared by server and clients |
| `src/server/server.ts` | Raid and elevator state machines, boss ground and air AI, factory siege, validation, Storage |
| `src/client/boss.ts` | Procedural rig: every part posed in code; assembly, Walker / Roller / Jet forms, crash |
| `src/client/attacks.ts` | Telegraphs, projectiles, missiles, laser, bombard, local hit checks |
| `src/client/elevator.ts`, `npc.ts` | Elevator cabin and ride, Dr. Jay and subtitles |
| `src/client/guns.ts`, `aim.ts` | Rifle, first-person view model, aim emote, remote rifles, ray casts |
| `src/client/flight.ts` | Parked jets, boarding, flight servo, boost, cannons, rockets, remote planes |
| `src/client/factory.ts` | Wall breach, roof fires and alarm beacons as the factory takes damage |
| `src/client/player.ts`, `combat.ts` | On-foot skills, HP, knockback, downed |
| `src/client/revive.ts` | Reviving a downed teammate (hold 4 in their ring, the heal box in hand) |
| `src/client/healthbars.ts` | Health bars over the other guards, and reporting your own health |
| `src/client/controls.tsx` | The HOW TO PLAY panel shown on the lift: a row per control, each starting with its button's art, worded for keys on PC and for the buttons on a phone, in the objective panel's colours with an orange rim; its X closes it for the rest of the raid. On a phone it sits at the very top of the screen |
| `src/client/minions.ts`, `world.ts` | Bots and drones, pylons, power cells, grav lifts, records screen |
| `src/client/sky.ts`, `cinematics.ts`, `hud.tsx` | Sky per phase, cinematic cameras, HUD |
| `src/client/audio.ts` | Music per phase, the hall's hum, positional and global sound effects, the SOUND toggle |
| `tools/build-composite.mjs` | Generates `assets/scene/main.composite` (the static factory and airfield) |

## Rebuild the static scene

Static scene (only while the scene is not open in the Creator Hub):

```bash
node tools/build-composite.mjs
```

Models are `.gltf` with textures shared from `assets/models/tex/`, so each image loads once. The HUD
is coded React-ECS (not Creator Hub-editable) because the roster and results are runtime lists.
