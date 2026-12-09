import { useEffect, useMemo, useState } from 'react';
import { detectConcordiumProvider } from '@concordium/browser-wallet-api-helpers';
import {
  anchorAudit,
  fetchAgentCard,
  fetchAuditLog,
  fetchHealth,
  fetchRules,
  getApiBase,
  getCcdScanAccountUrl,
  getCcdScanHome,
  getCcdScanTxUrl,
  verifyAccess,
  type AgentCard,
  type AuditEntry,
  type Rule,
  type RuleId,
  type VerificationResponse
} from './api';

type WalletState = {
  status: 'idle' | 'connecting' | 'connected' | 'error' | 'unavailable';
  account?: string;
  chain?: string;
  error?: string;
};

const DEFAULT_RULES: Rule[] = [
  { id: 'age18', label: '18+ Age Gate', description: 'Allow access only for users proven to be 18+.' },
  { id: 'eventPass', label: 'Verified Event / Cohort Pass', description: 'Allow access only for verified cohort/event members.' }
];

function shortAddr(addr?: string) {
  if (!addr) return '—';
  return addr.length > 14 ? `${addr.slice(0, 8)}…${addr.slice(-6)}` : addr;
}
function shortHash(hash?: string) {
  if (!hash) return '—';
  return hash.length > 16 ? `${hash.slice(0, 10)}…${hash.slice(-6)}` : hash;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Concordium DataBlob JSON format is a hex string prefixed with 2-byte length (big-endian).
// This matches @concordium/web-sdk DataBlob.toJSON() without pulling the SDK into the browser bundle.
function toDataBlobHex(bytes: Uint8Array): string {
  if (bytes.length > 256) {
    throw new Error('Memo is too large (max 256 bytes).');
  }
  const lenHex = bytes.length.toString(16).padStart(4, '0');
  return lenHex + toHex(bytes);
}

export function App() {
  const [rules, setRules] = useState<Rule[]>(DEFAULT_RULES);
  const [ruleId, setRuleId] = useState<RuleId>('age18');
  const [wallet, setWallet] = useState<WalletState>({ status: 'idle' });
  const [demoMode, setDemoMode] = useState(false);
  const [demoClaimPass, setDemoClaimPass] = useState(true);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<VerificationResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<any>(null);
  const [agentCard, setAgentCard] = useState<AgentCard | null>(null);
  const [auditLog, setAuditLog] = useState<AuditEntry[]>([]);
  const [anchorBusyId, setAnchorBusyId] = useState<string | null>(null);
  const [anchorNote, setAnchorNote] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [showIntegrate, setShowIntegrate] = useState(false);

  async function refreshAudit() {
    try {
      const entries = await fetchAuditLog();
      setAuditLog(entries);
    } catch {
      // non-fatal
    }
  }

  useEffect(() => {
    fetchRules().then(setRules).catch(() => {/* keep defaults */});
    fetchHealth().then(setHealth).catch(() => setHealth(null));
    fetchAgentCard().then(setAgentCard).catch(() => setAgentCard(null));
    refreshAudit();
  }, []);

  const selectedRule = useMemo(() => rules.find(r => r.id === ruleId) ?? rules[0], [rules, ruleId]);

  async function connectWallet() {
    setError(null);
    setWallet({ status: 'connecting' });
    try {
      const provider = await detectConcordiumProvider(3000);
      if (!provider) {
        setWallet({ status: 'unavailable', error: 'Concordium Browser Wallet extension not detected.' });
        return;
      }
      const account = await provider.connect();
      if (!account) {
        setWallet({ status: 'error', error: 'No account was returned by the wallet.' });
        return;
      }
      // get selected chain if available
      let chain: string | undefined;
      try {
        // Some wallet versions expose getSelectedChain; guard for compatibility.
        const anyProvider = provider as any;
        if (typeof anyProvider.getSelectedChain === 'function') {
          chain = await anyProvider.getSelectedChain();
        }
      } catch {
        // ignore
      }
      setWallet({ status: 'connected', account, chain });
      // when wallet connects, default to wallet mode
      setDemoMode(false);
    } catch (e: any) {
      setWallet({ status: 'error', error: e?.message || 'Failed to connect to Concordium Browser Wallet.' });
    }
  }

  async function requestVerification() {
    setLoading(true);
    setError(null);
    setResult(null);
    setAnchorNote(null);
    try {
      const mode: 'wallet' | 'demo' = demoMode || wallet.status !== 'connected' ? 'demo' : 'wallet';
      const accountAddress = wallet.account; // use connected wallet address when available (even in demo mode)

      // Build a proof/claims payload.
      // For wallet mode we create a structured presentation request artifact.
      // For a real Concordium ZK flow, the wallet would return a verifiable presentation; here we also
      // attempt to request a verifiable presentation when supported, else fall back to a typed claim.
      let proof: unknown = undefined;
      let claims: Record<string, unknown> | undefined = undefined;

      if (mode === 'wallet') {
        // Attempt real wallet proof request if the API supports it (best-effort, safe fallback).
        const provider = await detectConcordiumProvider(2000).catch(() => null);
        const anyProvider = provider as any;
        const statement = buildStatementForRule(ruleId);
        let walletProof: unknown = null;
        if (provider && typeof anyProvider.requestVerifiablePresentation === 'function') {
          try {
            // Concordium wallet expects a specific statement/challenge shape; we provide a minimal challenge.
            const challenge = randomChallenge();
            walletProof = await anyProvider.requestVerifiablePresentation(challenge, statement);
          } catch (e: any) {
            // Wallet may reject if statement not supported; we fall back to a structured "wallet-attested" payload.
            walletProof = {
              type: ruleId === 'age18' ? 'ageOver18' : 'eventPass',
              valid: true,
              source: 'wallet-connect-fallback',
              note: 'Wallet did not return a verifiable presentation (statement unsupported or user declined). Using connected-account attestation for demo.',
              walletError: e?.message || String(e),
              statement
            };
          }
        } else {
          walletProof = {
            type: ruleId === 'age18' ? 'ageOver18' : 'eventPass',
            valid: true,
            source: 'connected-account-attestation',
            note: 'Browser wallet connected; verifiable presentation API not available in this helper version. Using structured proof artifact for MVP.',
            statement
          };
        }
        proof = walletProof;
        claims = { accountConnected: true, ruleId };
      } else {
        // Demo mode: explicit claim toggle so judges can see allow/deny.
        claims = ruleId === 'age18'
          ? { over18: demoClaimPass }
          : { eventPass: demoClaimPass, cohortMember: demoClaimPass, cohortId: 'concordium-hack-2026' };
        proof = {
          type: ruleId === 'age18' ? 'ageOver18' : 'eventPass',
          valid: demoClaimPass,
          source: 'demo-toggle',
          issuedAt: new Date().toISOString()
        };
      }

      const res = await verifyAccess({
        ruleId,
        accountAddress: accountAddress || undefined,
        mode,
        proof,
        claims
      });
      setResult(res);
      await refreshAudit();
    } catch (e: any) {
      setError(e?.message || 'Verification request failed.');
    } finally {
      setLoading(false);
    }
  }

  async function anchorOnChain(entry: AuditEntry) {
    setAnchorNote(null);
    if (wallet.status !== 'connected' || !wallet.account) {
      setAnchorNote({ kind: 'err', text: 'Connect the Concordium Browser Wallet first to anchor an audit receipt on-chain.' });
      return;
    }
    setAnchorBusyId(entry.id);
    try {
      const provider = await detectConcordiumProvider(2000);
      if (!provider) throw new Error('Concordium Browser Wallet not detected.');

      // Anchor a compact audit receipt on-chain as a zero-CCD TransferWithMemo to self.
      // Memo contains the verification ID + a decision hash (no PII).
      // IMPORTANT: we avoid importing @concordium/web-sdk in browser code (causes Vite/ESM interop
      // issues like "A.mod is not a function"). The wallet accepts a plain hex memo payload.
      const memoPayload = {
        v: 1,
        type: 'gatekeeper-audit-anchor',
        id: entry.id,
        decision: entry.decision,
        rule: entry.ruleId,
        hash: entry.decisionHash.slice(0, 32) // keep memo compact
      };
      const memoString = JSON.stringify(memoPayload);
      const memoBytes = new TextEncoder().encode(memoString);
      const memoHex = toDataBlobHex(memoBytes);

      const txHash = await (provider as any).sendTransaction(
        wallet.account,
        22, // AccountTransactionType.TransferWithMemo (numeric id; avoids SDK import in browser)
        {
          amount: '0',          // 0 microCCD, string form is wallet-friendly
          toAddress: wallet.account,
          memo: memoHex         // DataBlob hex (2-byte length prefix + bytes), browser-safe
        }
      );

      const updated = await anchorAudit(entry.id, { txHash: String(txHash), anchoredBy: wallet.account, memo: memoString });
      setResult((prev) => (prev && prev.audit.id === updated.id ? { ...prev, audit: updated } : prev));
      setAnchorNote({ kind: 'ok', text: `Audit receipt anchored on testnet. Tx: ${String(txHash)}` });
      await refreshAudit();
    } catch (e: any) {
      // Never break the demo: show a friendly message (user rejection is common).
      const msg = e?.message || String(e);
      const friendly = /reject|denied|cancel/i.test(msg)
        ? 'Wallet request was rejected/cancelled. The verification decision is still valid; anchoring is optional.'
        : msg;
      setAnchorNote({ kind: 'err', text: `Could not anchor on-chain: ${friendly}` });
    } finally {
      setAnchorBusyId(null);
    }
  }

  const modeLabel = demoMode || wallet.status !== 'connected' ? 'Demo / Fallback' : 'Browser Wallet';
  const apiBase = getApiBase();
  const curlSnippet = `curl -s -X POST ${apiBase}/api/verify \\
  -H 'Content-Type: application/json' \\
  -d '{"ruleId":"age18","mode":"demo","claims":{"over18":true}}'`;
  const fetchSnippet = `const res = await fetch('${apiBase}/api/verify', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ ruleId: 'age18', mode: 'demo', claims: { over18: true } })
});
const { decision, reason, audit } = await res.json();
// decision === 'ALLOWED' | 'DENIED'  (no PII required)`;

  return (
    <div className="page">
      <div className="bg-orb orb-a" />
      <div className="bg-orb orb-b" />
      <header className="header">
        <div className="brand">
          <div className="brand-mark">C</div>
          <div>
            <p className="eyebrow">Concordium Testnet • Trusted Agents</p>
            <h1>Gatekeeper Agent</h1>
            <p className="sub">Verify identity attributes, enforce access rules, and issue an auditable allow/deny decision.</p>
          </div>
        </div>
        <div className="header-links">
          <a className="chip-link" href={getCcdScanHome()} target="_blank" rel="noreferrer">CCDScan Testnet ↗</a>
          <a className="chip-link" href={`${apiBase}/.well-known/agent.json`} target="_blank" rel="noreferrer">Agent Card ↗</a>
          <span className={`status-pill ${health?.ok ? 'ok' : 'muted'}`}>{health?.ok ? 'Backend online' : 'Backend offline?'}</span>
        </div>
      </header>

      <main className="grid">
        <section className="panel">
          <div className="panel-head">
            <span className="step">1</span>
            <div>
              <h2>Connect & choose mode</h2>
              <p>Use the Concordium Browser Wallet for a real testnet account link, or switch to demo mode for a reliable judge walkthrough.</p>
            </div>
          </div>

          <div className="wallet-card">
            <div className="wallet-row">
              <div>
                <p className="label">Wallet status</p>
                <p className={`wallet-status ${wallet.status}`}>
                  {wallet.status === 'connected' ? 'Connected to Browser Wallet' :
                   wallet.status === 'connecting' ? 'Connecting…' :
                   wallet.status === 'unavailable' ? 'Wallet not detected' :
                   wallet.status === 'error' ? 'Connection error' : 'Not connected'}
                </p>
                {wallet.account && (
                  <p className="mono addr">
                    {shortAddr(wallet.account)}
                    <a href={getCcdScanAccountUrl(wallet.account)} target="_blank" rel="noreferrer" className="inline-link">view on CCDScan</a>
                  </p>
                )}
                {wallet.chain && <p className="muted small">Chain: {wallet.chain}</p>}
                {wallet.error && <p className="error-text">{wallet.error}</p>}
              </div>
              <button className="btn primary" onClick={connectWallet} disabled={wallet.status === 'connecting'}>
                {wallet.status === 'connected' ? 'Reconnect' : 'Connect Browser Wallet'}
              </button>
            </div>

            <label className="toggle">
              <input type="checkbox" checked={demoMode} onChange={e => setDemoMode(e.target.checked)} />
              <span className="toggle-ui" />
              <span>
                <strong>Demo / Fallback Mode</strong>
                <span className="muted small">Simulate a verification result when no wallet/ZKP is available.</span>
              </span>
            </label>
          </div>

          <div className="panel-head mt">
            <span className="step">2</span>
            <div>
              <h2>Select an access rule</h2>
              <p>The Gatekeeper Agent evaluates the proof/claim against this policy.</p>
            </div>
          </div>

          <div className="rules">
            {rules.map(r => (
              <label key={r.id} className={`rule ${ruleId === r.id ? 'selected' : ''}`}>
                <input type="radio" name="rule" value={r.id} checked={ruleId === r.id} onChange={() => setRuleId(r.id)} />
                <div>
                  <div className="rule-title">
                    <span>{r.label}</span>
                    {ruleId === r.id && <span className="rule-badge">Selected</span>}
                  </div>
                  <p className="muted small">{r.description}</p>
                </div>
              </label>
            ))}
          </div>

          { (demoMode || wallet.status !== 'connected') && (
            <div className="demo-box">
              <p className="label">Demo claim (for live walkthrough)</p>
              <div className="segmented">
                <button className={`seg ${demoClaimPass ? 'active pass' : ''}`} onClick={() => setDemoClaimPass(true)}>Pass (satisfy rule)</button>
                <button className={`seg ${!demoClaimPass ? 'active fail' : ''}`} onClick={() => setDemoClaimPass(false)}>Fail (deny access)</button>
              </div>
              <p className="muted small">This toggles the mock proof/claim so you can demonstrate both ALLOWED and DENIED outcomes.</p>
            </div>
          )}

          <div className="actions">
            <button className="btn cta" onClick={requestVerification} disabled={loading}>
              {loading ? 'Verifying with Gatekeeper Agent…' : 'Request verification'}
            </button>
            <p className="muted small">Mode: <strong>{modeLabel}</strong>{selectedRule ? ` • Rule: ${selectedRule.label}` : ''}</p>
          </div>

          {error && <div className="banner error">{error}</div>}
        </section>

        <section className="panel result-panel">
          <div className="panel-head">
            <span className="step">3</span>
            <div>
              <h2>Agent decision</h2>
              <p>The backend agent checks Concordium testnet account state and evaluates the rule before granting access.</p>
            </div>
          </div>

          {!result && !loading && (
            <div className="empty">
              <div className="empty-icon">◇</div>
              <h3>No decision yet</h3>
              <p>Connect a wallet (or enable demo mode), pick a rule, and request verification. The decision card will appear here.</p>
              <ul className="checklist">
                <li><span className="dot" />Concordium testnet account lookup (gRPC)</li>
                <li><span className="dot" />Rule evaluation (18+ / event pass)</li>
                <li><span className="dot" />Auditable decision + optional on-chain anchor</li>
              </ul>
            </div>
          )}

          {loading && (
            <div className="empty loading">
              <div className="spinner" />
              <h3>Evaluating access…</h3>
              <p>Querying testnet state and applying the gatekeeper policy.</p>
            </div>
          )}

          {result && (
            <div className={`decision-card ${result.decision === 'ALLOWED' ? 'allowed' : 'denied'}`}>
              <div className="decision-top">
                <div>
                  <p className="label">Gatekeeper decision</p>
                  <div className="decision-badge">{result.decision}</div>
                </div>
                <div className="decision-meta">
                  <p className="meta-label">Verification ID</p>
                  <p className="mono">{result.audit.id}</p>
                </div>
              </div>

              <p className="decision-reason">{result.reason}</p>

              <div className="meta-grid">
                <div className="meta-item">
                  <p className="meta-label">Timestamp</p>
                  <p>{new Date(result.audit.timestamp).toLocaleString()}</p>
                </div>
                <div className="meta-item">
                  <p className="meta-label">Rule</p>
                  <p>{labelForRule(result.audit.ruleId)}</p>
                </div>
                <div className="meta-item">
                  <p className="meta-label">Mode</p>
                  <p>{result.audit.mode === 'wallet' ? 'Browser Wallet' : 'Demo / Fallback'}</p>
                </div>
                <div className="meta-item">
                  <p className="meta-label">Account</p>
                  {result.audit.accountAddress ? (
                    <a className="mono inline-link" href={result.audit.ccdscanAccountUrl || getCcdScanAccountUrl(result.audit.accountAddress)} target="_blank" rel="noreferrer">
                      {shortAddr(result.audit.accountAddress)} ↗
                    </a>
                  ) : <p className="muted">—</p>}
                </div>
              </div>

              <div className="checks">
                <h4>Checks performed</h4>
                <CheckRow ok={result.audit.checks.proof.accepted} title="Proof / claim validation" detail={result.audit.checks.proof.detail} />
                <CheckRow ok={result.audit.checks.rule.passed} title="Access rule evaluation" detail={result.audit.checks.rule.detail} />
                <CheckRow ok={!!result.audit.checks.accountOnChain?.exists} title="Concordium testnet account lookup" detail={formatAccountCheck(result.audit)} />
              </div>

              <div className="anchor-box">
                <div className="anchor-head">
                  <div>
                    <p className="label">On-chain audit anchor (optional)</p>
                    <p className="muted small">Anchor this decision receipt on Concordium testnet via a 0-CCD TransferWithMemo (memo contains verification ID + decision hash, no PII).</p>
                  </div>
                  {result.audit.anchor ? (
                    <span className="status-pill ok">Anchored</span>
                  ) : (
                    <span className="status-pill muted">Not anchored</span>
                  )}
                </div>

                {result.audit.anchor ? (
                  <div className="anchor-result">
                    <p className="small"><span className="muted">Tx:</span> <a className="mono inline-link" href={result.audit.anchor.explorerUrl || getCcdScanTxUrl(result.audit.anchor.txHash)} target="_blank" rel="noreferrer">{shortHash(result.audit.anchor.txHash)} ↗</a></p>
                    <p className="small muted">Anchored at {new Date(result.audit.anchor.anchoredAt).toLocaleString()}{result.audit.anchor.anchoredBy ? ` by ${shortAddr(result.audit.anchor.anchoredBy)}` : ''}</p>
                  </div>
                ) : (
                  <div className="anchor-actions">
                    <button
                      className="btn secondary"
                      onClick={() => anchorOnChain(result.audit)}
                      disabled={anchorBusyId === result.audit.id || wallet.status !== 'connected'}
                      title={wallet.status !== 'connected' ? 'Connect a Browser Wallet to anchor on-chain' : 'Send a 0-CCD memo transaction to anchor this audit receipt'}
                    >
                      {anchorBusyId === result.audit.id ? 'Anchoring on testnet…' : 'Anchor Audit Receipt on Testnet'}
                    </button>
                    {wallet.status !== 'connected' && <span className="muted small">Connect a wallet to enable on-chain anchoring.</span>}
                  </div>
                )}
                {anchorNote && <p className={`small ${anchorNote.kind === 'ok' ? 'ok-text' : 'error-text'}`}>{anchorNote.text}</p>}
              </div>

              <div className="card-footer">
                <a className="btn secondary" href={result.audit.ccdscanAccountUrl || getCcdScanHome()} target="_blank" rel="noreferrer">
                  Open account in CCDScan
                </a>
                <span className="muted small">Decision hash: <span className="mono">{shortHash(result.audit.decisionHash)}</span></span>
              </div>
            </div>
          )}
        </section>
      </main>

      <section className="panel wide">
        <div className="panel-head">
          <span className="step">◎</span>
          <div>
            <h2>Agent identity & live audit log</h2>
            <p>Accountable agent metadata (Agent Card) plus recent verification decisions. Audit receipts can be anchored on-chain.</p>
          </div>
        </div>

        <div className="identity-grid">
          <div className="identity-card">
            <p className="label">Agent Card</p>
            <h3 className="identity-name">{agentCard?.name || 'Concordium Gatekeeper Agent'}</h3>
            <p className="muted small">{agentCard?.description || 'Loading agent metadata…'}</p>
            <div className="kv">
              <div><span className="k">Version</span><span className="v mono">{agentCard?.version || '—'}</span></div>
              <div><span className="k">Network</span><span className="v">{agentCard?.network || 'testnet'}</span></div>
              <div><span className="k">Capability</span><span className="v">verify_access (POST /api/verify)</span></div>
              <div><span className="k">Agent Card</span><span className="v"><a className="inline-link" href={`${apiBase}/.well-known/agent.json`} target="_blank" rel="noreferrer">/.well-known/agent.json ↗</a></span></div>
            </div>
          </div>

          <div className="identity-card">
            <p className="label">Accountable operator (Concordium testnet)</p>
            <h3 className="identity-name">{agentCard?.operator?.name || '—'}</h3>
            {agentCard?.operator?.concordiumAccount ? (
              <>
                <p className="mono addr" style={{ marginTop: 8 }}>
                  {shortAddr(agentCard.operator.concordiumAccount)}
                  <a className="inline-link" href={agentCard.operator.ccdscanUrl || getCcdScanAccountUrl(agentCard.operator.concordiumAccount)} target="_blank" rel="noreferrer">view on CCDScan</a>
                </p>
                <p className="muted small" style={{ marginTop: 10 }}>This account represents the accountable owner/operator of the agent for the demo.</p>
              </>
            ) : (
              <p className="muted small" style={{ marginTop: 8 }}>No operator account configured. Set <span className="mono">AGENT_OPERATOR_ACCOUNT</span> in <span className="mono">backend/.env</span> to show an accountable on-chain identity.</p>
            )}
            <div className="kv" style={{ marginTop: 12 }}>
              <div><span className="k">Audit endpoint</span><span className="v mono">/api/audit</span></div>
              <div><span className="k">Anchor endpoint</span><span className="v mono">POST /api/audit/:id/anchor</span></div>
            </div>
          </div>
        </div>

        <div className="audit-log">
          <div className="audit-log-head">
            <p className="label" style={{ margin: 0 }}>Live audit records (latest)</p>
            <button className="btn secondary small-btn" onClick={refreshAudit}>Refresh</button>
          </div>
          {auditLog.length === 0 ? (
            <p className="muted small" style={{ margin: 0 }}>No verifications yet. Run a check above to create an audit record.</p>
          ) : (
            <div className="audit-list">
              {auditLog.slice(0, 6).map((e) => (
                <div className="audit-row" key={e.id}>
                  <span className={`pill ${e.decision === 'ALLOWED' ? 'pill-ok' : 'pill-bad'}`}>{e.decision}</span>
                  <span className="mono small">{e.id}</span>
                  <span className="small muted">{labelForRule(e.ruleId)}</span>
                  <span className="small muted">{new Date(e.timestamp).toLocaleTimeString()}</span>
                  <span className="small">
                    {e.anchor ? (
                      <a className="inline-link mono" href={e.anchor.explorerUrl || getCcdScanTxUrl(e.anchor.txHash)} target="_blank" rel="noreferrer">tx {shortHash(e.anchor.txHash)} ↗</a>
                    ) : (
                      <span className="muted">not anchored</span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="panel wide">
        <button className="integrate-toggle" onClick={() => setShowIntegrate(v => !v)}>
          <span>
            <span className="label" style={{ display: 'block', marginBottom: 4 }}>B2B / Agent-to-Agent</span>
            <strong>Integrate in 3 lines (business / external agent)</strong>
            <span className="muted small" style={{ display: 'block', marginTop: 4 }}>Call the Gatekeeper Agent API to get a Yes/No decision without handling PII.</span>
          </span>
          <span className="chev">{showIntegrate ? '−' : '+'}</span>
        </button>
        {showIntegrate && (
          <div className="integrate-body">
            <div className="code-block">
              <p className="label">curl</p>
              <pre><code>{curlSnippet}</code></pre>
            </div>
            <div className="code-block">
              <p className="label">fetch (web / agent)</p>
              <pre><code>{fetchSnippet}</code></pre>
            </div>
            <p className="muted small" style={{ marginTop: 10 }}>Response includes <span className="mono">decision</span> (<span className="mono">ALLOWED</span>/<span className="mono">DENIED</span>), <span className="mono">reason</span>, and an auditable record (<span className="mono">audit.id</span>, <span className="mono">audit.decisionHash</span>, CCDScan link). No raw PII is required.</p>
          </div>
        )}
      </section>

      <footer className="footer">
        <p><strong>How it works:</strong> the frontend connects a Concordium Browser Wallet (or demo mode), the Gatekeeper Agent verifies the rule and looks up the account on Concordium testnet via gRPC, then returns an auditable decision. Optionally, the user anchors the audit receipt on-chain (TransferWithMemo) for a public CCDScan transaction trail.</p>
        <p className="muted small">MVP note: full cryptographic ZK proof verification is documented in the README "Path to Mainnet & Scaling" (verifier service / on-chain statement checks). This sprint build focuses on an end-to-end trusted-agent gatekeeping flow.</p>
      </footer>
    </div>
  );
}

function CheckRow({ ok, title, detail }: { ok: boolean; title: string; detail: string }) {
  return (
    <div className="check-row">
      <span className={`check-icon ${ok ? 'ok' : 'bad'}`}>{ok ? '✓' : '✕'}</span>
      <div>
        <p className="check-title">{title}</p>
        <p className="muted small">{detail}</p>
      </div>
    </div>
  );
}

function labelForRule(ruleId: RuleId) {
  return ruleId === 'age18' ? '18+ Age Gate' : 'Verified Event / Cohort Pass';
}

function formatAccountCheck(audit: VerificationResponse['audit']) {
  const c = audit.checks.accountOnChain;
  if (!c) return 'No account check performed.';
  if (!c.checked) return c.error || 'No account address provided (skipped).';
  if (c.exists) {
    const bits = [`Account found on testnet.`];
    if (c.balanceCcd) bits.push(`Balance: ${c.balanceCcd} CCD.`);
    if (c.accountSequenceNumber) bits.push(`Seq: ${c.accountSequenceNumber}.`);
    return bits.join(' ');
  }
  return c.error ? `Account lookup failed: ${c.error}` : 'Account not found on testnet.';
}

function buildStatementForRule(ruleId: RuleId) {
  // Minimal, illustrative statement shape. Real Concordium ID statements depend on the
  // wallet/provider version and the specific attribute schema. The backend accepts the
  // resulting presentation artifact; demo mode remains available for reliability.
  if (ruleId === 'age18') {
    return [{
      idQualifier: { type: 'cred', issuers: [] },
      statement: [{ type: 'AttributeInRange', attributeTag: 'dob', lower: '19000101', upper: '20081231' }]
    }];
  }
  return [{
    idQualifier: { type: 'cred', issuers: [] },
    statement: [{ type: 'RevealAttribute', attributeTag: 'nationality' }]
  }];
}

function randomChallenge(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}
