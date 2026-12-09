import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { z } from 'zod';
import { anchorAudit, getAgentCard, getAuditLog, listRules, verifyAccess } from './agent.js';
import { getExplorerHomeUrl, getGrpcConfig } from './concordium.js';

const app = express();

const port = Number(process.env.PORT || 4000);
const corsOrigin = process.env.CORS_ORIGIN || 'http://localhost:5173';

app.use(cors({ origin: corsOrigin }));
app.use(express.json({ limit: '1mb' }));

const VerifySchema = z.object({
  ruleId: z.enum(['age18', 'eventPass']),
  accountAddress: z.string().min(10).max(120).optional().or(z.literal('')),
  mode: z.enum(['wallet', 'demo']),
  proof: z.unknown().optional(),
  claims: z.record(z.unknown()).optional()
});

const AnchorSchema = z.object({
  txHash: z.string().regex(/^[0-9a-fA-F]{64}$/),
  anchoredBy: z.string().min(10).max(120).optional(),
  memo: z.string().max(500).optional()
});

app.get('/.well-known/agent.json', (req, res) => {
  const card = getAgentCard();
  // Make endpoint URLs absolute for convenience when consumed by other agents/tools.
  const base = `${req.protocol}://${req.get('host')}`;
  res.json({
    ...card,
    endpoints: {
      health: `${base}${card.endpoints.health}`,
      verify: `${base}${card.endpoints.verify}`,
      audit: `${base}${card.endpoints.audit}`,
      agentCard: `${base}${card.endpoints.agentCard}`
    }
  });
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'concordium-gatekeeper-agent',
    network: 'testnet',
    grpc: getGrpcConfig(),
    explorer: getExplorerHomeUrl(),
    time: new Date().toISOString()
  });
});

app.get('/api/rules', (_req, res) => {
  res.json({ ok: true, rules: listRules() });
});

app.post('/api/verify', async (req, res) => {
  const parsed = VerifySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ ok: false, error: 'Invalid request', details: parsed.error.flatten() });
  }
  try {
    const result = await verifyAccess({
      ...parsed.data,
      accountAddress: parsed.data.accountAddress || undefined
    });
    return res.json(result);
  } catch (err: any) {
    console.error('verify error', err);
    return res.status(500).json({ ok: false, error: 'Verification failed', message: err?.message || String(err) });
  }
});

app.get('/api/audit', (_req, res) => {
  res.json({ ok: true, entries: getAuditLog() });
});

app.post('/api/audit/:id/anchor', (req, res) => {
  const parsed = AnchorSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ ok: false, error: 'Invalid anchor payload', details: parsed.error.flatten() });
  }
  const result = anchorAudit(req.params.id, parsed.data);
  if (!result.ok) {
    return res.status(404).json(result);
  }
  return res.json({ ok: true, entry: result.entry });
});

app.get('/', (_req, res) => {
  res.type('text/plain').send('Concordium Gatekeeper Agent backend is running. See /api/health or /.well-known/agent.json');
});

app.listen(port, () => {
  console.log(`[gatekeeper-backend] listening on http://localhost:${port}`);
  console.log(`[gatekeeper-backend] CORS origin: ${corsOrigin}`);
  console.log(`[gatekeeper-backend] Concordium gRPC: ${JSON.stringify(getGrpcConfig())}`);
});
