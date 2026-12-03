// Shared canonical signing payload: binds wallet ownership to the endpoint, chain and complete request.
export function deskAuthMessage(action: string, chainId: number, body: Record<string, unknown>, expires: number) {
  const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'auth').sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sorted(x)])) : v;
  return `Clashy player trade\nChain: ${chainId}\nAction: ${action}\nExpires: ${expires}\nRequest: ${JSON.stringify(sorted(body))}`;
}
