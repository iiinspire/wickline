# Wickline

Wickline is a command-line trading terminal for HSK. Tell it “reduce entries in sideways markets, but keep my order size fixed.” It can compare a pullback strategy with a range breakout, show the individual trades that change, and apply an eligible configuration to the next entry in your testnet vault.

[Terminal video](https://github.com/iiinspire/wickline/releases/download/v2.0.0/Wickline-terminal.mp4) · [Download v2.0.0](https://github.com/iiinspire/wickline/releases/tag/v2.0.0) · [Testnet vault](https://testnet-explorer.hskchain.net/address/0x0ec184d149eeb1999fd1cdbd67ecec9866bf5158)

## Run on macOS

Install Node.js 24 or newer and use a shell with curl. From a tagged GitHub release, run

```sh
npx --yes https://github.com/iiinspire/wickline/releases/download/v2.0.0/iiinspire-wickline-2.0.0.tgz
```

From a source checkout, run `npm ci` and `npm start`. Use `npm start -- --offline` for the bundled recording. Node 24 may print a notice about its built-in SQLite module. Public npm distribution uses the package name `@iiinspire/wickline` when published.

## Inside the terminal

| Command | Example |
|---|---|
| Market and fills | `/status`, `/trades` |
| Inspect and edit | `/strategy`, `/strategy set strategy=breakout breakoutBars=25`, `/strategy lock orderSize` |
| Compare on held-out bars | `/replay strategy=breakout risingSma=true` |
| Connect your model | `/model`, `/model status` |
| Ask open-ended questions | `What is the difference between RSI and a breakout?` |
| Request a research proposal | `/tune I want fewer trades. Keep the order size fixed.` |
| Allow a validated change | `/tune --apply Reduce drawdown. Keep the order size fixed.` |
| Review and use a proposal | `/strategy proposal`, `/strategy adopt 1`, `/strategy history`, `/strategy rollback` |
| Personal testnet execution | `/vault init`, `/vault status`, `/keeper start`, `/keeper status`, `/keeper stop` |

For a single command, run `wickline --offline replay strategy=breakout` or `wickline ask "What is a pullback?"` after installing the tarball globally. In the interactive terminal use Ctrl+C to cancel generation and /exit to leave.

### Strategy and evidence

Both strategies use closed Gate HSK/USDT 15-minute candles. The pullback rule buys above SMA200 when RSI(2) falls below 5 and exits on RSI above 70 or a 3% closing-price stop. The breakout buys above the preceding 20-bar high and exits below the preceding 10-bar low or on its stop. The optional rising-SMA filter compares the moving average with four bars earlier. Historical analogs compare seven prior, disjoint windows.

By default a simulation starts with 0.04 reference USDT, places 0.01 orders, fills at the next bar open, and models 25 basis points per side. It excludes gas and uses reference-market prices. A live order uses the same configured size in **test USDT** and obtains fresh HSKSwap quotes. Pool prices and simulated returns are distinct from settlement amounts.

Wickline requests 60 days of history in pages. The model receives only the earlier 70% when proposing up to two candidates. Local code evaluates the reserved 30% and reports actual coverage, closed trades, simulated return, drawdown, and added or removed fills. Automatic adoption requires five closed trades on each side of the comparison, an improvement on the stated objective (fewer trades, lower drawdown, or higher return), and respect for locked fields and numeric bounds. The first eligible candidate in the model's ranking is adopted. /strategy adopt is an explicit override of the evidence gate. A new version affects the next entry. The position already open uses its entry version through exit. Set your own bounds with /strategy limit FIELD MIN MAX.

### Bring your own model

The presets use OpenAI-compatible Chat Completions. Choose DeepSeek, OpenAI, or a custom base URL and model ID. Use HTTPS for remote providers or HTTP on localhost. The CLI sends research context and conversation directly to the selected provider. General chat has read-only data access. To request automatic tuning from ordinary input, start with `Tune and apply: ...` or `调整并应用：...`. The model has no shell, signer, or transaction tool. Live news requires a separate source.

Keys can stay in memory, come from `OPENAI_API_KEY`, `DEEPSEEK_API_KEY`, or `WICKLINE_MODEL_KEY` (custom), or be stored in macOS Keychain. The local profile holds model settings, strategy versions, proposals, and its private executor state. Choose a separate directory per vault with `WICKLINE_STATE` (default `~/.wickline`). The package contains public contract artifacts, candles and demo receipts.

### Personal vault on HashKey testnet

1. Run /vault init. The CLI creates an encrypted owner keystore and displays the address if funding is needed. An existing owner can supply `OWNER_KEYSTORE` and, optionally, `OWNER_PASSWORD_FILE`.
2. Fund the owner with at least 0.04 test USDT and enough native test HSK for deployment, execution and the 0.003 test HSK executor transfer. Run /vault init again and review the amounts before confirming. It deploys the capped vault, seals historical execution and then funds it. Repeat the same command to resume an interrupted setup.
3. For an existing compatible personal vault, use /vault import-executor with the dedicated test executor, then /vault connect ADDRESS. The CLI verifies chain 133, runtime code, pair, router, quoter, fee and executor identity. A new profile connecting to an already open position requires its entry-version journal to resume execution.
4. Run /keeper start on a computer that can stay online. Closing the chat leaves the detached keeper running. /keeper stop stops the local process. /vault pause and /vault resume change the on-chain mandate. /vault withdraw USDT or /vault withdraw WHSK returns the selected balance to the owner and pauses trading.

The vault enforces a 0.01 test USDT per-buy cap, a cumulative 0.04 buy budget and a 48-hour mandate on new deployments. Sells do not restore spent budget. The executor checks both quote directions and the minimum output. Trade intent is journaled before broadcast, and confirmed fills link to their receipts.

### Reproduce

```sh
npm ci
npm test
forge test --use /path/to/solc-0.8.4 --offline
npm test
npm pack
```

The Foundry suite checks on-chain limits, authorization and reverts. With Anvil and the compiled mock contracts present, the Node suite also deploys a fresh personal vault on an isolated chain 133, buys, sells, pauses, resumes and withdraws. Hosted-model protocol tests use an explicitly local compatible fixture.

The public proof contains two **real testnet swaps triggered by historical bars**. The buy spent 0.01 test USDT. The sell returned 0.009940090011319402 before gas. [Buy receipt](https://testnet-explorer.hskchain.net/tx/0x7ab6cb235d20fb6ae2db8f5f9623a1f879245d8e00d4d8d3c9bb168081c1d21c) · [Sell receipt](https://testnet-explorer.hskchain.net/tx/0xe84fda43878178a43bca9b2d0dff1b67387c8290a58eddb71fdc1dca24ad1e0a)
