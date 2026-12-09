import crypto from 'node:crypto';
import type { AgentCard, AuditEntry, Decision, RuleId, VerificationRequest, VerificationResponse } from './types.js';
import { checkAccountOnChain, getExplorerAccountUrl, getExplorerTxUrl } from './concordium.js';

const RULES: Record<RuleId, { label: string; description: string }> = {
  age18: {
    label: '18+ Age Gate',
    description: 'Allow access only when the user proves they are 18 or older (ID attribute / ZK proof).'
  },
  eventPass: {
    label: 'Verified Event / Cohort Pass',
    description: 'Allow access only for verified cohort/event members (membership attribute / ZK proof).'
  }
};

const auditLog: AuditEntry[] = [];

export function listRules() {
  return Object.entries(RULES).map(([id, v]) => ({ id, ...v }));
}

export function getAuditLog(): AuditEntry[] {
  return [...auditLog].reverse();
}

export function getAgentCard(): AgentCard {
  const operatorAccount = (process.env.AGENT_OPERATOR_ACCOUNT || '').trim() || undefined;
  return {
    name: process.env.AGENT_NAME || 'Concordium Gatekeeper Agent',
    version: process.env.AGENT_VERSION || '1.0.0',
    description:
      process.env.AGENT_DESCRIPTION ||
      'A Trusted Agent that verifies Concordium identity claims/rules and returns auditable ALLOWED/DENIED access decisions (testnet MVP).',
    network: 'testnet',
    operator: {
      name: process.env.AGENT_OPERATOR_NAME || 'Hackathon Demo Operator',
      concordiumAccount: operatorAccount,
      ccdscanUrl: operatorAccount ? getExplorerAccountUrl(operatorAccount) : undefined
    },
    capabilities: [
      {
        id: 'verify_access',
        name: 'Verify Access',
        description: 'Evaluate a proof/claim against an access rule and Concordium testnet account state; return an auditable decision.',
        endpoint: '/api/verify',
        method: 'POST'
      }
    ],
    endpoints: {
      health: '/api/health',
      verify: '/api/verify',
      audit: '/api/audit',
      agentCard: '/.well-known/agent.json'
    }
  };
}

function nowIso() {
  return new Date().toISOString();
}

function makeId() {
  return `vrf_${crypto.randomBytes(6).toString('hex')}`;
}

function computeDecisionHash(input: {
  id: string;
  timestamp: string;
  ruleId: RuleId;
  mode: 'wallet' | 'demo';
  accountAddress?: string;
  decision: Decision;
  reason: string;
}): string {
  // Stable, human-auditable hash over the decision record (used for on-chain memo anchoring).
  const payload = JSON.stringify(input);
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function evaluateRule(ruleId: RuleId, req: VerificationRequest): { passed: boolean; detail: string } {
  const claims = (req.claims || {}) as Record<string, unknown>;
  const proof = req.proof as any;

  if (ruleId === 'age18') {
    // Accept: demo claim over18===true, or a proof payload that indicates an age-min threshold >= 18
    if (claims.over18 === true) return { passed: true, detail: 'Claim asserted: over18=true (demo/wallet claim).' };
    if (proof && typeof proof === 'object') {
      // Heuristic support for common Concordium proof shapes / our demo payload
      const threshold = proof.ageMin ?? proof.minAge ?? proof?.statement?.minAge;
      if (typeof threshold === 'number' && threshold >= 18) {
        return { passed: true, detail: `Proof indicates age threshold >= 18 (minAge=${threshold}).` };
      }
      if (proof.type === 'ageOver18' && proof.valid === true) {
        return { passed: true, detail: 'ZK age proof payload marked valid (ageOver18).' };
      }
    }
    return { passed: false, detail: 'No valid 18+ proof/claim provided.' };
  }

  // eventPass
  if (claims.eventPass === true || claims.cohortMember === true) {
    return { passed: true, detail: 'Claim asserted: verified event/cohort membership.' };
  }
  if (proof && typeof proof === 'object') {
    if (proof.type === 'eventPass' && proof.valid === true) {
      return { passed: true, detail: 'Membership proof payload marked valid (eventPass).' };
    }
    if (typeof proof.cohortId === 'string' && proof.cohortId.length > 0 && proof.valid === true) {
      return { passed: true, detail: `Membership proof valid for cohort "${proof.cohortId}".` };
    }
  }
  return { passed: false, detail: 'No valid event/cohort membership proof/claim provided.' };
}

function evaluateProof(req: VerificationRequest): { provided: boolean; accepted: boolean; detail: string } {
  const hasProof = req.proof !== undefined && req.proof !== null;
  const hasClaims = req.claims && Object.keys(req.claims).length > 0;

  if (req.mode === 'demo') {
    if (hasProof || hasClaims) {
      return { provided: true, accepted: true, detail: 'Demo mode: proof/claims accepted for hackathon flow (no on-chain ZK verifier configured).' };
    }
    return { provided: false, accepted: false, detail: 'Demo mode selected but no demo claim/proof was supplied.' };
  }

  // Wallet mode: we accept a wallet-supplied proof payload as the presentation artifact.
  // NOTE: Full cryptographic verification of Concordium ZK presentations requires the verifier service / statement-specific checks.
  // For this MVP we validate structure + use on-chain account state as a trust anchor, and log the presentation.
  if (hasProof) {
    const p: any = req.proof;
    const looksStructured = typeof p === 'object';
    const hasAnyMarker = !!(p?.proof || p?.verifiablePresentation || p?.type || p?.statement || p?.valid !== undefined);
    if (looksStructured && hasAnyMarker) {
      return {
        provided: true,
        accepted: true,
        detail: 'Wallet proof/presentation payload received and structurally accepted. (MVP: cryptographic verification delegated to Concordium wallet/proof flow; see README for mainnet verifier path.)'
      };
    }
    return { provided: true, accepted: false, detail: 'Wallet proof payload was present but not in a recognized structure.' };
  }

  if (hasClaims) {
    // Wallet flow may supply derived boolean claims after local proof handling.
    return { provided: true, accepted: true, detail: 'Wallet-derived claims accepted.' };
  }

  return { provided: false, accepted: false, detail: 'No wallet proof/claims supplied.' };
}

export async function verifyAccess(req: VerificationRequest): Promise<VerificationResponse> {
  const requireOnChain = (process.env.REQUIRE_ONCHAIN_ACCOUNT || 'true').toLowerCase() === 'true';
  const allowDemo = (process.env.ALLOW_DEMO_MODE || 'true').toLowerCase() === 'true';

  if (req.mode === 'demo' && !allowDemo) {
    const audit: AuditEntry = {
      id: makeId(),
      timestamp: nowIso(),
      ruleId: req.ruleId,
      mode: req.mode,
      accountAddress: req.accountAddress,
      decision: 'DENIED',
      reason: 'Demo mode is disabled by server configuration.',
      decisionHash: '',
      checks: {
        rule: { passed: false, detail: 'Not evaluated (demo disabled).' },
        proof: { provided: false, accepted: false, detail: 'Demo mode disabled.' }
      }
    };
    audit.decisionHash = computeDecisionHash(audit);
    auditLog.push(audit);
    return { ok: true, decision: audit.decision, reason: audit.reason, audit };
  }

  const proofCheck = evaluateProof(req);
  const ruleCheck = evaluateRule(req.ruleId, req);

  let accountCheck: AuditEntry['checks']['accountOnChain'] | undefined;
  let accountOk = true;

  if (req.accountAddress && req.accountAddress.trim().length > 0) {
    const info = await checkAccountOnChain(req.accountAddress.trim());
    accountCheck = {
      checked: true,
      exists: info.exists,
      balanceCcd: info.balanceCcd,
      accountSequenceNumber: info.accountSequenceNumber,
      error: info.error
    };
    // In wallet mode the account must exist on-chain. In demo mode we record the lookup but don't block
    // (useful for offline judging / placeholder addresses).
    accountOk = req.mode === 'demo' ? true : info.exists;
  } else {
    accountCheck = { checked: false, exists: false, error: 'No account address provided.' };
    // In demo mode we can allow without an address; in wallet mode we require it.
    accountOk = req.mode === 'demo' ? true : false;
  }

  // Decision policy:
  // - proof must be accepted
  // - rule must pass
  // - wallet mode: connected account must exist on Concordium testnet (real on-chain check)
  // - demo mode: on-chain lookup is best-effort and never blocks the demo flow
  const onChainRequirementSatisfied =
    req.mode === 'demo'
      ? true
      : (!requireOnChain || (accountCheck.checked ? accountCheck.exists : false));
  const passed = proofCheck.accepted && ruleCheck.passed && onChainRequirementSatisfied && (req.mode === 'demo' ? true : accountOk);

  const decision: Decision = passed ? 'ALLOWED' : 'DENIED';

  const reasons: string[] = [];
  if (!proofCheck.accepted) reasons.push(proofCheck.detail);
  if (!ruleCheck.passed) reasons.push(ruleCheck.detail);
  if (req.mode !== 'demo' && !accountOk) reasons.push('Connected wallet account could not be verified on Concordium testnet.');
  if (requireOnChain && accountCheck.checked && !accountCheck.exists) reasons.push('Account not found on Concordium testnet (or lookup failed).');
  if (passed) reasons.push('All gatekeeper checks passed.');

  const audit: AuditEntry = {
    id: makeId(),
    timestamp: nowIso(),
    ruleId: req.ruleId,
    mode: req.mode,
    accountAddress: req.accountAddress?.trim() || undefined,
    decision,
    reason: reasons.join(' '),
    decisionHash: '',
    checks: {
      accountOnChain: accountCheck,
      rule: ruleCheck,
      proof: proofCheck
    },
    ccdscanAccountUrl: req.accountAddress ? getExplorerAccountUrl(req.accountAddress.trim()) : undefined
  };
  audit.decisionHash = computeDecisionHash(audit);

  auditLog.push(audit);
  // keep log bounded for demo
  if (auditLog.length > 200) auditLog.shift();

  return { ok: true, decision, reason: audit.reason, audit };
}

export function anchorAudit(
  id: string,
  input: { txHash: string; anchoredBy?: string; memo?: string }
): { ok: true; entry: AuditEntry } | { ok: false; error: string } {
  const entry = auditLog.find((e) => e.id === id);
  if (!entry) return { ok: false, error: 'Audit entry not found.' };

  const txHash = (input.txHash || '').trim();
  if (!/^[0-9a-fA-F]{64}$/.test(txHash)) {
    return { ok: false, error: 'Invalid txHash (expected 64 hex chars).' };
  }

  entry.anchor = {
    txHash,
    explorerUrl: getExplorerTxUrl(txHash),
    anchoredAt: nowIso(),
    anchoredBy: input.anchoredBy?.trim() || undefined,
    memo: input.memo?.trim() || undefined
  };

  return { ok: true, entry };
}
