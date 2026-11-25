// Expo's default Metro config, plus one change: Privy's optional Solana helpers resolve to an empty module, because
// Clashy on Base uses Privy's EVM wallet only and ships no Solana code.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const config = getDefaultConfig(__dirname);
const EMPTY = path.join(__dirname, 'shims/empty.js');
const SOLANA = /^@solana(-program)?\//;
const resolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (ctx, name, platform) => {
  if (SOLANA.test(name)) return { type: 'sourceFile', filePath: EMPTY };
  return resolve ? resolve(ctx, name, platform) : ctx.resolveRequest(ctx, name, platform);
};
module.exports = config;
