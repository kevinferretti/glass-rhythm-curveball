# Decisions

## Product Direction

- The core mode is ranked 1v1 competition, not casual chaos.
- The base duel must be fun in a plain arena before adding obstacles, powerups, ranking, or progression.
- Competitive readability matters more than spectacle. Effects should help players judge depth, timing, spin, and contact.

## Arena And Controls

- The arena is a symmetric rectangular 3D tunnel.
- The tunnel should be relatively short and immediate so faster shots feel readable instead of distant.
- The near and far walls are full-wall goals.
- There is no visual floor preference. Top, bottom, left, and right faces should feel equally important.
- The player paddle is a square that moves anywhere on the near goal wall.
- Active pointer control maps directly to paddle position so the paddle can reach every part of the wall.
- Camera framing is calculated from viewport dimensions so the goal wall stays visible and reachable across desktop and mobile.

## Visual Direction

- The chosen look is the clean glass rhythm-court direction from the concept sheet.
- Use transparent glass walls, luminous square perimeter frames, cyan/amber identity color, and restrained rhythm-reactive effects.
- Avoid generic neon tunnel visuals, heavy particle clutter, floor markings, and any sports layout that implies a bottom court.
- The moving square perimeter frame tracks the ball's current depth. It must not reveal the final landing point.
- Ball color shifts by depth: warmer when far, brighter cyan-white when close.
- Paddle-contact blast circles are removed because they obscure play and feel too noisy.

## Shot Model

- Paddle impact offset controls aim.
- Paddle swipe velocity controls spin/curve.
- Serves start just inside the serving wall and inherit recent paddle swipe, so players can flick before clicking to serve with spin.
- Small accidental paddle movement should not create meaningful spin.
- Intentional swipes ramp from a minimum threshold to a capped maximum spin value.
- Curve is strongest shortly after contact, then decays quickly so shots remain readable and counterable.
- Extreme spin is capped by transverse speed limits so powerful shots do not become random.
- Base pace should start brisk and support much faster high-rally speeds; forward speed and sideways curve are capped separately for readability.
- Corner traps are mitigated deterministically: true corner paddle hits are slightly softened, and wall bounces deep in a corner get a small inward escape nudge plus spin damping.
- The bot predicts curved shots by simulating a short copy of the current ball path.

## Technical Stack

- Use Vite, TypeScript, and Three.js for the browser-first prototype.
- Keep physics custom while the game is still a focused paddle-ball duel.
- Use automated Playwright verification for canvas rendering, ball movement, paddle reach, and viewport framing.
- Online multiplayer currently has server-authoritative WebSocket rooms as the existing server-routed mode. The protocol keeps reliable and unreliable/sequenced channels explicit so WebRTC DataChannel direct rooms can be added for casual/private same-city play, with WebTransport still available later for server-authoritative datagrams.
- Online feel should come from local prediction, opponent paddle interpolation, authoritative event fast-forward, and small visual correction blending rather than streaming rendered positions from the server.
- Solo online bot rooms should use the same WebSocket/server-authoritative path as multiplayer so one person can test network feel without needing a second player.
- Online rooms reserve disconnected player slots briefly with reconnect tokens so transient network loss does not immediately end a match.
- Online authoritative human paddle movement is target-clamped and capped on both the server and browser predictor with the same bounded response as local human play; solo online bot rooms keep the deterministic bot's own target-speed and acceleration profile for feel comparisons.

## Deferred

- WebTransport is deferred until hosting/browser support makes it worth adding as a second transport adapter.
- Obstacles and powerups are deferred until the base duel has a clear skill ceiling.
- Ranked should avoid random powerups; casual modes can explore them later.
