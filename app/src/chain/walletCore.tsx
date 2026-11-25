// The player's wallet, shared by every on-chain screen. One context, three ways to fill it:
//   - wallet.web.tsx: Privy (email or Google; Privy makes a Base wallet for you), or a browser wallet already on Base
//     (Coinbase Wallet, MetaMask) when no Privy app is set. Either way it holds USDC only: Clashy's relay pays the gas,
//     so there is never any ETH to buy.
//   - wallet.tsx (phones) and EXPO_PUBLIC_CLASHY_DEV_WALLET=1: a device-held test key on the local fork.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { IS_MAINNET, deviceSigner, loadWallet, type WalletSigner } from './client';

export type WalletState = {
  /** loading → out (signed out) → creating (Privy is making the wallet) → in; `setup` = a key or app id is missing. */
  status: 'loading' | 'out' | 'creating' | 'in' | 'setup' | 'error';
  signer: WalletSigner | null;
  login?: () => void;
  logout?: () => void;
  /** Privy: show the wallet's private key in Privy's own frame (this app never sees it). */
  exportKey?: () => void;
  /** Privy funding flow (card or exchange) into the wallet as USDC on Base; real-money mainnet builds only. */
  addFunds?: () => void;
  error?: string;
};
export const WalletCtx = createContext<WalletState>({ status: 'loading', signer: null });
export const useWallet = () => useContext(WalletCtx);

/** The device-held test wallet (local fork only). */
export function DeviceWallet({ children }: { children: ReactNode }) {
  const [state, setState] = useState<WalletState>({ status: 'loading', signer: null });
  useEffect(() => {
    // a key kept on the device is for the local fork only: real USDC needs Privy (web today; phones need the Privy Expo build)
    if (IS_MAINNET) { setState({ status: 'setup', signer: null, error: 'Setup required: sign-in on Base mainnet needs Privy (the device test wallet is for the local fork only)' }); return; }
    loadWallet().then((k) => setState({ status: 'in', signer: deviceSigner(k) })).catch((e) => setState({ status: 'error', signer: null, error: String(e) }));
  }, []);
  return <WalletCtx.Provider value={state}>{children}</WalletCtx.Provider>;
}
