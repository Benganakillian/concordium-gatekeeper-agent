export type RuleId = 'age18' | 'eventPass';

export type Decision = 'ALLOWED' | 'DENIED';

export interface VerificationRequest {
  ruleId: RuleId;
  accountAddress?: string;
  // 'wallet' = came from browser wallet flow; 'demo' = fallback toggle for live demo
  mode: 'wallet' | 'demo';
  // Optional proof/presentation payload from wallet or demo form.
  proof?: unknown;
  // Optional claims used by demo mode (e.g. { over18: true })
  claims?: Record<string, unknown>;
}

export interface AuditAnchor {
  txHash: string;
  explorerUrl: string;
  anchoredAt: string;
  anchoredBy?: string;
  memo?: string;
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  ruleId: RuleId;
  mode: 'wallet' | 'demo';
  accountAddress?: string;
  decision: Decision;
  reason: string;
  decisionHash: string;
  checks: {
    accountOnChain?: {
      checked: boolean;
      exists: boolean;
      balanceCcd?: string;
      accountSequenceNumber?: string;
      error?: string;
    };
    rule: {
      passed: boolean;
      detail: string;
    };
    proof: {
      provided: boolean;
      accepted: boolean;
      detail: string;
    };
  };
  // A compact reference users can look up on CCDScan (account/tx context)
  ccdscanAccountUrl?: string;
  anchor?: AuditAnchor;
}

export interface VerificationResponse {
  ok: boolean;
  decision: Decision;
  reason: string;
  audit: AuditEntry;
}

export interface AgentCard {
  name: string;
  version: string;
  description: string;
  network: 'testnet';
  operator: {
    name: string;
    concordiumAccount?: string;
    ccdscanUrl?: string;
  };
  capabilities: Array<{
    id: string;
    name: string;
    description: string;
    endpoint: string;
    method: string;
  }>;
  endpoints: {
    health: string;
    verify: string;
    audit: string;
    agentCard: string;
  };
}
