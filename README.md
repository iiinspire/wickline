# Wickline

Wickline watches HSK spot markets and trades WHSK against test USDT on HSKSwap through a capped strategy vault. The trading desk lets visitors inspect the latest decision, replay earlier candles one at a time, and open the actual testnet transaction receipts.

[Live trading desk](https://wickline-gray.vercel.app) · [Watch the demo (1 min 22 s)](https://wickline-gray.vercel.app/demo.mp4) · [Testnet buy receipt](https://testnet-explorer.hskchain.net/tx/0x7ab6cb235d20fb6ae2db8f5f9623a1f879245d8e00d4d8d3c9bb168081c1d21c) · [Testnet sell receipt](https://testnet-explorer.hskchain.net/tx/0xe84fda43878178a43bca9b2d0dff1b67387c8290a58eddb71fdc1dca24ad1e0a)

## Trading logic

The strategy adapts Larry Connors' RSI(2) pullback idea to closed 15-minute Gate HSK/USDT candles. Above the 200-bar simple moving average, Wilder RSI(2) below 5 opens a long position. RSI above 70 or a close 3% below the market reference entry closes it. Missing history, stale prices and bars with zero reported volume inhibit trading. These thresholds and intraday exits are Wickline's adaptation. [RSI(2) strategy background](https://chartschool.stockcharts.com/table-of-contents/trading-strategies-and-models/trading-strategies/rsi-2)

A local seven-nearest-neighbors model compares RSI, distance to the moving average, and the last four bars' return with earlier non-overlapping windows. It reports observed one-hour outcomes as context. The trading rules control orders. No hosted model key is required.

The reference market sets the signal. The HSKSwap 0.30% testnet pool supplies executable quotes. Its token prices are denominated in test assets, so nominal prices across the venues cannot be compared.

## Verification

The deployed vault on chain 133 limits each buy to 0.01 test USDT and lifetime buy volume to 0.04 test USDT. The keeper cannot withdraw or redirect proceeds. Each trade checks the forward and reverse quotes and the minimum output. The owner can pause or withdraw. The demo's two real swaps used signals from historical bars. The owner then permanently closed replay execution. Live orders require the latest closed bar, a valid deadline and a fresh mandate. [Verified vault](https://testnet-explorer.hskchain.net/address/0x0ec184d149eeb1999fd1cdbd67ecec9866bf5158)

See `data/proof.json` for the swap hashes, fill sizes, signal times, mined times and read-only rejection. The recorded round trip returned 0.009940090011319402 test USDT on 0.01 input before gas. The dashboard shows simulated P&L separately. Replay allocates 25% of available cash, fills on the next bar's opening price with a 25 bps cost per side, and marks open inventory at the close. The hold benchmark invests 100% on the first eligible open, with the same entry cost. Replay excludes gas and assumes a fill even when the next bar reports zero volume.

## Run

Node 24+, npm, and curl are required. From this directory:

```sh
npm ci
npm test
npm run build
npm start
```

The desk opens at `http://127.0.0.1:4348`. Gate supplies the rolling candle window. If Gate cannot be reached, the server can use the executor's timestamped feed or the bundled recording. The page marks stale data. A keeper heartbeat older than three minutes clears the live position display and inhibits the public trading signal. The keeper checks its own market feed and the vault directly. A sleeping or disconnected keeper host pauses execution until it returns. The contract expires automatically.

Foundry tests cover position transitions, capped spend, stale bars, expired authority, replay protection, withdrawal and quote guards. Set the local solc path if needed.

```sh
forge test --use /path/to/solc-0.8.4 --offline
```

## Disposable testnet deployment

Use a new private state directory and a dedicated test wallet funded with native test HSK and the configured test USDT. Configure `WICKLINE_OWNER`, `OWNER_KEYSTORE`, `OWNER_PASSWORD_FILE` and `WICKLINE_STATE` outside the source tree. Run the following commands only to create a funded chain-133 test deployment and replace this checkout's evidence. Each labeled transaction is journaled before broadcast. Reuse the same state directory to resume.

```sh
solc --optimize --combined-json abi,bin contracts/WicklineVault.sol -o dist/contract --overwrite
node scripts/prove.mjs
npm run build
node scripts/keeper.mjs --once
npm run keeper
```

The keeper uses a dedicated, locally stored executor key in the private state directory. Run a single instance per directory. Its gas is funded with 0.003 test HSK. The owner keeps withdrawal authority. The desk's Sites Worker reads status from an R2 binding named BUCKET. To enable remote reporting, set HEARTBEAT_TOKEN as a Worker secret and put an origin and matching token in the private state directory's service.json. The signing keys stay on the keeper host.

## Event track

Vercel serves the desk and its demo video at `/demo.mp4`. The two read-only API routes use the deployed market and vault service. The authorized executor runs on its keeper host.

AI Agent Trading, HSK Chain Horizon Hackathon · Seoul. The working deployment uses HSK testnet. The organizer requires an HSK mainnet contract for Demo Day teams. [Official rules](https://luma.com/mwn8lt3q)
