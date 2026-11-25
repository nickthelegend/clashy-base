// Privy's package imports its optional Solana helpers even in EVM-only apps. Clashy on Base never calls them
// (Privy runs with walletChainType 'ethereum-only'), so those imports resolve to this empty module.
module.exports = {};
