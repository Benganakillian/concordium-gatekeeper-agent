# Concordium Gatekeeper Agent (Trusted Agents MVP)

A clean, hackathon-ready **Concordium testnet** MVP: a lightweight web app + backend "Gatekeeper Agent" that evaluates an identity/access rule, checks Concordium testnet account state, and returns an auditable **`ALLOWED` / `DENIED`** decision.

Built for the **Concordium Trusted Agents** sprint (2-hour build target) with a judge-friendly UI and a reliable demo fallback.

## What it does

- **Connects to Concordium Browser Wallet** (testnet) and reads the connected account address.
- Lets a user pick an access rule:
  - **18+ Age Gate** (age attribute / ZK proof concept)
  - **Verified Event / Cohort Pass** (membership attribute / ZK proof concept)
- Sends a verification request to the **Gatekeeper Agent** backend.
- The agent:
  1. validates the supplied proof/claim payload (wallet presentation artifact or demo claim),
  2. evaluates the selected access rule,
  3. looks up the account on **Concordium testnet** via gRPC (`@concordium/web-sdk`),
  4. returns a structured decision + audit entry.
- The UI shows a clear **decision card** with rule, timestamp, verification ID, check breakdown, and a **CCDScan testnet** link.

> **Demo/Fallback Mode:** the UI includes a toggle to simulate a passing/failing proof so judges can walk through the full flow even if the Browser Wallet extension or a specific ZK statement is unavailable during the demo.

## How it uses Concordium testnet

This MVP is wired to Concordium testnet in the following concrete ways:

1. **Browser Wallet (frontend)** — uses `@concordium/browser-wallet-api-helpers` to detect/connect the Concordium Browser Wallet and obtain the user's testnet account address. The UI links the account to CCDScan testnet.
2. **On-chain account lookup (backend agent)** — uses `@concordium/web-sdk` (`ConcordiumGRPCNodeClient`) against the public testnet gRPC endpoint (`grpc.testnet.concordium.com:20000`) to fetch real account info (existence, balance, sequence number). This is the trust anchor the agent uses to confirm the account is a real testnet account.
3. **Verify & Access flow (agent decisioning)** — models a Concordium "Verify and Access" gate: a user presents an identity attribute proof (age/membership). The backend evaluates the rule and produces an access decision. The wallet proof request is attempted via `requestVerifiablePresentation` when available (best-effort), with a structured fallback payload for demo reliability.
4. **Agent Card & accountable identity** — backend exposes `GET /.well-known/agent.json` (name, version, capabilities, network=`testnet`, accountable operator account). The UI shows this identity and links the operator account to CCDScan.
5. **Optional on-chain audit anchor (real wallet tx)** — from the decision card, a connected wallet can anchor an audit receipt on testnet via a **0 CCD `TransferWithMemo`** signed by the Browser Wallet (`sendTransaction`). The memo carries a compact receipt (`verificationId` + decision hash, no PII). The returned tx hash is posted to `POST /api/audit/:id/anchor` and shown as a CCDScan transaction link.
6. **Testnet account & transaction lookup / explorer traceability** — every decision includes a verification ID, timestamp, decision hash, and CCDScan testnet account link; anchored decisions also include a real CCDScan transaction link (`?dentity=transaction&dhash=...`).

**Not included in this 2-hour MVP (by design):** a deployed verifier contract/on-chain registry write and full cryptographic verification of Concordium ZK presentations server-side. The code and README document the exact mainnet-hardening path below.

## Project structure

```text
concordium-hack/
├── backend/                  # Node/TypeScript API + gatekeeper agent
│   ├── src/
│   │   ├── index.ts          # Express API (health, rules, verify, audit)
│   │   ├── agent.ts          # Gatekeeper decision logic + in-memory audit log
│   │   ├── concordium.ts     # Concordium testnet gRPC account lookup helper
│   │   └── types.ts          # Shared backend types
│   ├── .env.example
│   ├── package.json
│   └── tsconfig.json
├── frontend/                 # React + Vite web UI
│   ├── src/
│   │   ├── App.tsx           # Wallet connect, rule selection, decision UI
│   │   ├── api.ts            # Backend API client
│   │   ├── main.tsx
│   │   ├── styles.css
│   │   └── vite-env.d.ts
│   ├── .env.example
│   ├── index.html
│   ├── package.json
│   ├── tsconfig.json
│   └── vite.config.ts
├── package.json              # npm workspaces + concurrent dev script
├── .gitignore
└── README.md
```

## Prerequisites

- Node.js 18+ (Node 20 recommended)
- npm 9+
- (Optional for real wallet flow) [Concordium Browser Wallet](https://chromewebstore.google.com/detail/concordium-wallet/mnnkpffndmickbiakofclnpoiajlegmg) configured for **testnet** and funded with testnet CCD from the faucet.

## Run locally

1. **Install dependencies** (from repo root):

```bash
npm install
```

2. **Configure environment**:

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Default backend `.env` (works out of the box):

```env
PORT=4000
CORS_ORIGIN=http://localhost:5173
CCD_GRPC_HOST=grpc.testnet.concordium.com
CCD_GRPC_PORT=20000
CCD_GRPC_USE_SSL=true
REQUIRE_ONCHAIN_ACCOUNT=true
ALLOW_DEMO_MODE=true
```

3. **Start backend + frontend together**:

```bash
npm run dev
```

- Frontend: http://localhost:5173
- Backend: http://localhost:4000
- Health check: http://localhost:4000/api/health

Or run separately:

```bash
npm run dev -w backend
npm run dev -w frontend
```

## Demo script (judge-friendly, ~90 seconds)

1. Open the app. (Optional) click **Connect Browser Wallet** to link a real Concordium testnet account — the address and CCDScan link appear.
2. Leave **Demo / Fallback Mode** ON for a guaranteed walkthrough (or OFF to use the connected wallet flow).
3. Select **18+ Age Gate** and click **Request verification** with "Pass" selected → see **ALLOWED** card (ID, timestamp, checks, decision hash, CCDScan link).
4. (Optional, real on-chain) Click **Anchor Audit Receipt on Testnet** → approve the 0-CCD TransferWithMemo in Browser Wallet → the card shows a real CCDScan **transaction** link; the audit log updates.
5. Switch the demo claim to **Fail** and request again → see **DENIED**.
6. Show **Agent identity & live audit log** (/.well-known/agent.json, accountable operator account) and the **Integrate in 3 lines** panel (A2A/B2B `curl`/`fetch`).
7. Point out the real testnet gRPC account lookup in `backend/src/concordium.ts`.

## API

- `GET /.well-known/agent.json` — Agent Card (identity, capabilities, endpoints, accountable operator)
- `GET /api/health` — service status + configured Concordium gRPC endpoint
- `GET /api/rules` — available access rules
- `POST /api/verify` — run gatekeeper verification (returns ALLOWED/DENIED + audit record)
- `GET /api/audit` — in-memory audit log (latest first)
- `POST /api/audit/:id/anchor` — attach a real on-chain anchor tx hash to an audit record

Example verify request:

```bash
curl -X POST http://localhost:4000/api/verify \
  -H 'Content-Type: application/json' \
  -d '{
    "ruleId": "age18",
    "mode": "demo",
    "accountAddress": "3U4sfVSqGG6XK8Z1o3W7q9n2m5k8p1r4t6y7u8i9o0pQwErTy1",
    "claims": { "over18": true },
    "proof": { "type": "ageOver18", "valid": true }
  }'
```

Example anchor request (after wallet sends a 0-CCD TransferWithMemo):

```bash
curl -X POST http://localhost:4000/api/audit/<verificationId>/anchor \
  -H 'Content-Type: application/json' \
  -d '{ "txHash": "<64-hex-tx-hash>", "anchoredBy": "<your-testnet-account>" }'
```

## Path to Mainnet & Scaling

This MVP proves the trusted-agent gatekeeping UX and Concordium testnet integration. For mainnet/production:

1. **Real ZK proof verification (Verify & Access):**
   - Use Concordium ID verifiable presentations end-to-end: frontend requests a presentation from the Browser Wallet for a concrete statement (e.g. age >= 18, membership attribute).
   - Backend verifies the presentation cryptographically using Concordium verifier libraries/service (statement + challenge/nonce + proof verification) instead of accepting a structural payload.
   - Bind proofs to a server-generated challenge and expiry to prevent replay.

2. **On-chain agent registry / audit anchoring:**
   - Register the Gatekeeper Agent in an on-chain Agent Registry (agent ID, owner, policy hash, public metadata).
   - Anchor audit decisions on-chain (hash of decision + policy + timestamp) or emit events from a small verifier contract so decisions are independently verifiable.

3. **Policy & rules engine:**
   - Move rules to signed, versioned policies (policy ID/hash logged per decision).
   - Support composable rules (age + residency + membership), issuer allowlists, and revocation checks.

4. **Security & operations:**
   - AuthN/AuthZ for API consumers, rate limiting, WAF, and strict input validation.
   - Persistent audit store (Postgres) with tamper-evident hashing; secrets in a vault; structured logging/metrics/tracing.
   - Key management/HSM for any signing agent identities.

5. **Scaling:**
   - Stateless verification API behind a load balancer; queue/worker for async verification and on-chain anchoring.
   - Cache chain lookups; use dedicated Concordium node/gRPC infra (or managed node) with health checks and fallover.
   - Multi-tenant policy configuration for many apps using the same Gatekeeper Agent.

6. **Mainnet migration:**
   - Switch gRPC endpoint/config to mainnet, update CCDScan links, and use mainnet-issued Concordium ID credentials.
   - Complete security review/audit of verifier logic and any smart contracts before mainnet launch.

## Notes / assumptions (sprint defaults)

- **Network:** Concordium **testnet** (`grpc.testnet.concordium.com:20000`, CCDScan `https://testnet.ccdscan.io/`).
- **Proof handling:** the MVP accepts a wallet/demo proof payload structurally and enforces the rule + real testnet account lookup. Full cryptographic ZK verification is the documented next step (see above). This keeps the live demo reliable.
- **Audit log:** in-memory (resets on restart) for hackathon simplicity; designed as structured records ready for persistence/anchoring.
- **No secrets required** to run the demo; wallet interaction happens in the browser.

## Tech stack

- Frontend: React + Vite + TypeScript, `@concordium/browser-wallet-api-helpers`
- Backend: Node.js + Express + TypeScript, `@concordium/web-sdk` (gRPC), `zod`
- Network: Concordium testnet + CCDScan testnet
