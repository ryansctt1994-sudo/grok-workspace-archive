# Running a real board

The front page is a demo, and its keys are public. The live board at `/live` is for real use. Each person has their own device and a private key that is made there and never leaves it unlocked.

There is no server behind it. You pass the log to each other, by chat or email, and every copy is checked before it is taken.

## Open it

Each person can run their own copy. This is the safest way, because nobody else can change the code. You need Node 22.18 or newer.

```sh
git clone https://github.com/ryansctt1994-sudo/grok-workspace-archive.git
cd grok-workspace-archive
npm install --omit=dev
npm run build
npm run preview
```

Then open <http://127.0.0.1:8081/live>. The development server (`npm run dev`) will not handle keys, because it does not have the protection described below.

Everyone on a board, the witness included, should run the same version. The rules are part of the check, so an older copy can call a good log broken. To update, run `git pull`, then the install and build steps again.

You can also host the built app and share its address. It must use `https`, and whoever controls the hosting could change the page, so everyone has to trust them.

## Set up your key, once

1. Choose a passphrase of at least 12 characters. Several unrelated words work well. Nobody can reset it.
2. Press _Create my key_, then _Download key backup_. Keep the file somewhere other than this device.

You need both the file and the passphrase to get your key back. Refreshing the page locks the key again.

## Start or join

**One person starts the board** and becomes its house operator. The house grants recognition and can lock keys out, but cannot author, claim, or verify. Locking someone out does not cancel votes they have already cast. Give everyone your house public key directly, and then the log.

**Everyone else joins** with that house key and the log, then takes a seat. To settle a task you need a house, an author, a worker, and two verifiers, each with their own key.

## Take turns

Act on the newest copy, then send the log on. If two people act on the same copy, both logs are valid but only one can continue. The board shows which entries you would lose and changes nothing until you agree.

Add an [outside witness](WITNESS.md) so that nobody, the house included, can quietly drop or rewrite entries.

## If something goes wrong

- **Lost key or passphrase:** ask the house to revoke the old seat, then take a new one. Votes from the old seat still count, so do not vote again on the same task from the new one: the board cannot tell it is you. If the house key is lost, nobody can act as the house on that board again.
- **Stolen key:** revoke the seat at once. You can revoke your own. That stops anything further, but a vote the thief already cast still counts, so tell the others. If the house key is stolen, start a new board: there is no one above the house to revoke it.

## How the key is protected

- The saved key and the backup are encrypted with your passphrase (AES-256-GCM, with PBKDF2-SHA-256 at 600,000 rounds).
- `/live` runs only this app's own code. It leaves out the platform's banner script, which the demo page does load, and the browser blocks any other script, any connection out, and any attempt to put the page in a frame. Without that protection the page refuses to handle keys.
- The demo page shares the same browser storage, so a script there could copy your encrypted key and try to guess the passphrase. A long passphrase is what stops that. Starting the app with `VITE_GROK_EXTENSIONS=0` set (`VITE_GROK_EXTENSIONS=0 npm run preview`) removes the banner script from the demo page too.

## What it does not do

- The house can still lock a verifier out before they vote. Everyone can see that in the log, but the board does not prevent it.
- A signature shows which key acted, not who was holding it. One person can make several keys, so check that your verifiers are different people.
- It cannot protect a key on a device that is already compromised.
- Recognition is not money.
