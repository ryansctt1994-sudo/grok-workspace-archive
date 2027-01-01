# Running the outside witness

The board's own check cannot see entries cut off the end of the log: whatever is left still links up. A witness closes that gap. It signs how long the log was and its last hash. Anyone holding that signed checkpoint can tell if entries later go missing or change.

**It only works if the witness is someone else.** Run it on a computer the board's operator does not control, under a key the operator never sees. If one person runs both, they can cut the log and sign the shorter one.

## Set up, once

You need Node 22.18 or newer, and the board's house public key. On the [live board](LIVE.md), it is under _Pass the log on_. Do not witness a demo log for real use: its house key is public, so anyone can sign as the house.

```sh
git clone https://github.com/ryansctt1994-sudo/grok-workspace-archive.git
cd grok-workspace-archive
npm install --omit=dev
node scripts/witness.mjs init --house <house public key>
```

This prints your witness public key. Give it directly to the people who will check the log, not through the operator.

Your private key and the history of what you signed are in `~/.open-board-witness`. Keep that folder private and back it up. The tool refuses to sign without its history, because a witness that forgets can be talked into signing a cut log. If you restore a backup, make sure it is the latest one.

## Sign a log

Get the log from the operator (_Copy public log_ on the board), save it as `log.json`, then:

```sh
node scripts/witness.mjs sign log.json --out checkpoint.json
```

It signs only if every entry checks out and the log extends everything you signed before. Publish `checkpoint.json` somewhere the operator cannot edit.

If it says `REFUSED`, nothing was signed. Keep that `log.json`: together with your last checkpoint it is the evidence that the log was changed.

## Check a log

Anyone can do this, with no witness of their own:

```sh
node scripts/witness.mjs check log.json checkpoint.json --witness <witness key> --house <house key>
```

Or paste the checkpoint and the witness key into _Outside witness_ on the board.

## What it does not do

- Entries added after the latest checkpoint are not covered until the next one. Sign often enough that the gap does not matter.
- It shows that the log was kept whole, not that the work or the votes were honest.
- One witness can be lost, or can side with the operator. Several independent ones would be stronger.
