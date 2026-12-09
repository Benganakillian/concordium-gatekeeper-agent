import { AccountAddress } from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient, credentials } from '@concordium/web-sdk/nodejs';

export interface ChainAccountInfo {
  exists: boolean;
  address: string;
  balanceCcd?: string;
  accountSequenceNumber?: string;
  accountIndex?: string;
}

const host = process.env.CCD_GRPC_HOST || 'grpc.testnet.concordium.com';
const port = Number(process.env.CCD_GRPC_PORT || 20000);
const useSsl = (process.env.CCD_GRPC_USE_SSL || 'true').toLowerCase() === 'true';

let client: ConcordiumGRPCNodeClient | null = null;

function getClient(): ConcordiumGRPCNodeClient {
  if (!client) {
    const creds = useSsl ? credentials.createSsl() : credentials.createInsecure();
    // web-sdk v7 Node client constructor: (address, port, credentials, options?)
    client = new ConcordiumGRPCNodeClient(host, port, creds, { timeout: 15000 });
  }
  return client;
}

function microCcdToCcd(micro: bigint): string {
  const whole = micro / 1000000n;
  const frac = (micro % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}

export async function getAccountInfo(address: string): Promise<ChainAccountInfo> {
  const c = getClient();
  const accountAddress = AccountAddress.fromBase58(address);
  const info = await c.getAccountInfo(accountAddress);
  // info.accountAmount is a CcdAmount-like (microCCD bigint); sequence number also bigint-like
  const amountMicro = BigInt(info.accountAmount.microCcdAmount ?? info.accountAmount.toString());
  return {
    exists: true,
    address,
    balanceCcd: microCcdToCcd(amountMicro),
    accountSequenceNumber: info.accountNonce?.toString?.() ?? String((info as any).accountNonce ?? ''),
    accountIndex: (info as any).accountIndex?.toString?.() ?? undefined
  };
}

export async function checkAccountOnChain(address: string): Promise<ChainAccountInfo & { error?: string }> {
  try {
    return await getAccountInfo(address);
  } catch (err: any) {
    // gRPC not found / invalid account -> treat as not existing
    const message = err?.message || String(err);
    const notFound = /not found|unknown|does not exist/i.test(message);
    return {
      exists: false,
      address,
      error: notFound ? undefined : message
    };
  }
}

export function getExplorerAccountUrl(address: string): string {
  // CCDScan testnet account page
  return `https://testnet.ccdscan.io/?dcount=1&dentity=account&daddress=${encodeURIComponent(address)}`;
}

export function getExplorerTxUrl(txHash: string): string {
  return `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${encodeURIComponent(txHash)}`;
}

export function getExplorerHomeUrl(): string {
  return 'https://testnet.ccdscan.io/';
}

export function getGrpcConfig() {
  return { host, port, useSsl };
}
