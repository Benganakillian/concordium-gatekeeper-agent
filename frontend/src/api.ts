export type RuleId = 'age18' | 'eventPass';

export interface Rule {
  id: RuleId;
  label: string;
  description: string;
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
  decision: 'ALLOWED' | 'DENIED';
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
    rule: { passed: boolean; detail: string };
    proof: { provided: boolean; accepted: boolean; detail: string };
  };
  ccdscanAccountUrl?: string;
  anchor?: AuditAnchor;
}

export interface VerificationResponse {
  ok: boolean;
  decision: 'ALLOWED' | 'DENIED';
  reason: string;
  audit: AuditEntry;
}

export interface AgentCard {
  name: string;
  version: string;
  description: string;
  network: 'testnet';
  operator: { name: string; concordiumAccount?: string; ccdscanUrl?: string };
  capabilities: Array<{ id: string; name: string; description: string; endpoint: string; method: string }>;
  endpoints: { health: string; verify: string; audit: string; agentCard: string };
}

const API_BASE = (import.meta as any).env?.VITE_API_BASE || 'http://localhost:4000';

export async function fetchRules(): Promise<Rule[]> {
  const res = await fetch(`${API_BASE}/api/rules`);
  if (!res.ok) throw new Error(`Failed to load rules (${res.status})`);
  const data = await res.json();
  return data.rules;
}

export async function verifyAccess(payload: {
  ruleId: RuleId;
  accountAddress?: string;
  mode: 'wallet' | 'demo';
  proof?: unknown;
  claims?: Record<string, unknown>;
}): Promise<VerificationResponse> {
  const res = await fetch(`${API_BASE}/api/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || data?.error || `Verification failed (${res.status})`);
  }
  return data;
}

export async function fetchHealth(): Promise<any> {
  const res = await fetch(`${API_BASE}/api/health`);
  return res.json();
}

export async function fetchAgentCard(): Promise<AgentCard> {
  const res = await fetch(`${API_BASE}/.well-known/agent.json`);
  if (!res.ok) throw new Error(`Failed to load agent card (${res.status})`);
  return res.json();
}

export async function fetchAuditLog(): Promise<AuditEntry[]> {
  const res = await fetch(`${API_BASE}/api/audit`);
  if (!res.ok) throw new Error(`Failed to load audit log (${res.status})`);
  const data = await res.json();
  return data.entries || [];
}

export async function anchorAudit(id: string, payload: { txHash: string; anchoredBy?: string; memo?: string }): Promise<AuditEntry> {
  const res = await fetch(`${API_BASE}/api/audit/${encodeURIComponent(id)}/anchor`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Anchor failed (${res.status})`);
  return data.entry;
}

export function getCcdScanHome(): string {
  return 'https://testnet.ccdscan.io/';
}

export function getCcdScanAccountUrl(address: string): string {
  return `https://testnet.ccdscan.io/?dcount=1&dentity=account&daddress=${encodeURIComponent(address)}`;
}

export function getCcdScanTxUrl(txHash: string): string {
  return `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${encodeURIComponent(txHash)}`;
}

export function getApiBase(): string {
  return API_BASE;
}
