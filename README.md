# DeckScans

Scan your Magic: The Gathering cards with your phone camera, keep track of your collection, and build Commander decks.

- **Scan:** point the camera at a card and line the name up in the gold box. The name is read on your phone and matched against every card on Scryfall.
- **Versions:** the app works out the exact printing from the collector line (set + number) and the card art. A confirm screen lets you cycle versions and set foil / etched before adding. Auto-add only fires when both the card and version are certain.
- **Collection:** counts, filters by color, sort, export as a list or CSV.
- **Decks:** add basics in bulk, see every token your deck makes, swap cards, change versions, commander (with partners/backgrounds), 100-card / singleton / color identity / banned checks, mana curve, and export for Moxfield, Arena, Archidekt and MTGO.
- **Playtest:** play your deck against 1–3 bots running any of 206 Commander precons (decklists from [MTGJSON](https://mtgjson.com)) or a pasted list. A simplified rules engine (`play.js`) handles turns, mana, casting, combat (flying, trample, deathtouch, first strike, lifelink…), commander tax and damage. `rules.js` reads card text into effects; anything it can't run is listed before the game and you resolve it by hand with the in-game tools.
- **Backup:** everything is saved in your browser. Use Collection → Export / backup to save a backup file.

Card data and images come from [Scryfall](https://scryfall.com). Text reading uses [Tesseract.js](https://github.com/naptha/tesseract.js).
DeckScans is unofficial Fan Content. Not approved or endorsed by Wizards of the Coast.
