# DeckScans

Scan your Magic: The Gathering cards with your phone camera, keep track of your collection, and build Commander decks.

- **Scan:** point the camera at a card and line the name up in the gold box. The name is read on your phone and matched against every card on Scryfall.
- **Versions:** the app works out the exact printing from the collector line (set + number) and the card art. A confirm screen lets you cycle versions and set foil / etched before adding. Auto-add only fires when both the card and version are certain.
- **Collection:** counts, filters by color, sort, export as a list or CSV.
- **Decks:** add basics in bulk, see every token your deck makes, swap cards, change versions, commander (with partners/backgrounds), 100-card / singleton / color identity / banned checks, mana curve, and export for Moxfield, Arena, Archidekt and MTGO.
- **Playtest:** play your deck against 1–3 bots running any of 206 Commander precons (decklists from [MTGJSON](https://mtgjson.com)) or a pasted list. The engine (`play.js`) handles turns, mana, casting, combat, commander tax and damage. Card abilities come from the [Forge](https://github.com/Card-Forge/forge) project's card scripts (`forge/`), run by `forge.js`; `rules.js` reads card text as a fallback. Out of all 34,482 Forge card scripts, Of the 31,757 Commander-legal cards, 99.9% have every ability wired into the engine (checked by a strict audit that each static, replacement, trigger, keyword and action the card uses is actually applied, not just recognized); 16 cards still skip one rule (e.g. Butcher Orgg, Caged Sun, Fblthp's library plotting) and 12 aren't supported. Optional formats are built in: Planechase, Archenemy, and Unfinity Attractions and stickers. Anything that can't run is listed before the game, and you can fix it by hand with the in-game tools.
- **Rules details in the tester:** cards that aren't Commander-legal (banned, Arena-only, silver-bordered) are marked red in decks and the collection and left out of games. Loops: the player in control picks how many times an optional loop runs (or ∞); a forced loop that can't end the game is a draw. Mindslaver lets the controller play the other player's turn. Banding follows 702.22. Companions get their own slot, a deckbuilding check, and pay {3} to put into hand. Dredge is offered on every draw. Text-changing cards rewrite the card from a dropdown.
- **Backup:** everything is saved in your browser. Use Collection → Export / backup to save a backup file.

Card data and images come from [Scryfall](https://scryfall.com). Text reading uses [Tesseract.js](https://github.com/naptha/tesseract.js).
DeckScans is unofficial Fan Content. Not approved or endorsed by Wizards of the Coast.

## License and credits

DeckScans is licensed under the GNU General Public License v3.0 (see `LICENSE`).

- Card scripts in `forge/` come from [Forge](https://github.com/Card-Forge/forge) (GPL-3.0), © the Forge team and contributors. They are repacked unchanged apart from removing Oracle text and deck-building hints.
- Card data and images: [Scryfall](https://scryfall.com). Precon decklists: [MTGJSON](https://mtgjson.com).
- Magic: The Gathering is © Wizards of the Coast. DeckScans is unofficial Fan Content, not approved or endorsed by Wizards of the Coast.
