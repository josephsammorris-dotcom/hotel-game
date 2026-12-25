# Hotel

A 3D browser version of the 1986 MB board game **Hotel**: buy land, build hotels, add entrances and leisure
facilities, and bankrupt your rivals when they stay at your hotels. Pass-and-play for 2–4 players, with
computer opponents to fill any seat.

Built with [three.js](https://threejs.org/) and plain JavaScript. The whole game ships as a single
self-contained page, `dist/index.html`, so it can be opened locally or hosted anywhere.

## Playing

Play online: **https://hotel-game.josephsammorris.workers.dev**


Open `dist/index.html` in a modern browser (Chrome, Edge, Safari or Firefox). It needs WebGL2, which every
current phone, tablet and computer has. Progress is saved in the browser after every move.

**Graphics** (Table options → Graphics): *Auto* picks a look to suit the device and adjusts as you play;
*Full*, *Lite* and *Low* fix the look. Table options → Advanced has a frame-rate counter and individual
performance switches for testing.

## Playing on a TV with phones

1. On the computer connected to the TV, open **https://hotel-game.josephsammorris.workers.dev/?tv**
   (or press *Play on a TV with phones* on the start screen).
2. Each player scans the QR code (or types the address shown) on their phone, enters a name and picks a colour.
3. Fill any empty seats with computer players on the TV, then press **Start game** on the TV or any phone.

The board, dice, spinner and music play on the TV. Each phone follows its own car and shows that player's money,
deeds and decisions. A phone that locks or loses signal rejoins its seat when reopened; if one disappears for good,
the TV can let a computer play that seat until it's back. If the TV page is reloaded, the game carries on.

How it works: the rules engine is deterministic, so every screen runs its own copy of the game and applies the
same moves in the same order. The TV is the referee: it checks each move a phone asks for, runs the computer
players, and broadcasts every move. `src/worker.js` is the relay: a Cloudflare Durable Object per room code that
passes messages between the TV and the phones.

## Project layout

| Path | What it is |
| --- | --- |
| `src/engine.js` | The rules: a seeded, deterministic game state machine (no graphics) |
| `src/bots.js` | Computer players |
| `src/board-1986.js`, `src/scenery-1986.js` | Board layout, hotel data and scenery placement |
| `src/board3d.js` | The 3D board: models, cars, weather, day/night, fireworks, performance tiers |
| `src/sound.js`, `src/sound-assets.js` | Music and sound effects (recorded samples embedded as data) |
| `src/game.template.html` | The page: interface, game flow, and placeholders the build fills in |
| `src/worker.js` | Cloudflare Worker: serves the game and runs the TV-to-phones relay (one Durable Object per room) |
| `build.py` | Inlines everything into `dist/index.html` |
| `tests/tests.js` | Rules tests |
| `tests/sim.js` | Plays thousands of computer-vs-computer games checking the rules never break |

## Building and testing

Needs Python 3 and Node.js.

```sh
python3 build.py          # writes dist/index.html
node tests/tests.js       # rules tests
node tests/sim.js 1000    # 1,000 simulated games
```

Or with npm: `npm run build`, `npm test`.

## Hosting

`wrangler.jsonc` configures Cloudflare Workers to serve `dist/` as a static site. With the repository connected
in Cloudflare (Workers & Pages → Create application → GitHub), every push to `main` is deployed automatically.

## Credits

Sound sources and licences are listed in-game (Table options → Sound credits) and in `src/sound.js`.
Original board game © MB Games, 1986; this is a fan recreation for personal play.

## Remastered edition

This is the look everyone gets at the main address and on the TV. Phones that join a TV game keep the light look. Players can switch between
*Remastered* and *Classic* in Settings, or add `?classic` to the address (for a TV: `?tv&classic`); `?remaster` forces the remaster. A device that
fails to load it falls back to Classic by itself. It is the same game with a high-end
renderer layered on top: `src/remaster.js` (lighting, grass, trees, water, windows, lens effects, wildlife, title film), `src/remaster-models.js`
(the hotels, Bank, Town Hall, entrances and four player cars) and `src/remaster.css`
(menus and in-game display). In the classic look neither changes anything. If frames run slow it sheds detail in steps (sharpness, then its own
quality levels 3 to 0, then the ordinary Lite and Low looks).
