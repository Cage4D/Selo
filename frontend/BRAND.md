# Selo brand guide

Selo helps people compare options on Cardano. A reader should be able to spot the strike, expiry and premium before deciding what to do next.

![Ink #101B36, Paper #F7F9FD, Cobalt #294BCC, Call #116466, Put #65439A](docs/palette.svg)

## Color and attention

- **Ink on white** gives prices and amounts the strongest contrast. Use paper for navigation and column headings, and slate `#53617A` for supporting text.
- **Cobalt** leads the eye to the primary action. Use white labels on solid cobalt and dark blue on the pale selection tint. Keep keyboard focus visible on both light and dark surfaces.
- **Teal and violet** distinguish calls and puts without suggesting a winning side. Always include the words “Call” and “Put”.
- **Green** `#116343` marks completion. **Amber** `#804508` asks for attention. **Crimson** `#AB2344` identifies an error. Explain the state and the next step in words.

## Type, motion and voice

Use Instrument Sans for the wordmark and landing headlines. Set dashboard text in Geist, with tabular figures for amounts. Pair 18–20 px Hugeicons with clear labels. Aim for 44 px touch targets.

Use the silver mark at launch and glass motion on the landing page. Respect reduced motion. Keep market rows steady during refreshes.

Use short verbs such as “Review” and “Connect wallet”. Label partial results and show the network. Reserve “Confirmed” for a transaction verified on chain.

[Palette values](src/palette.css) · [Text contrast checks](tests/palette.test.ts)
