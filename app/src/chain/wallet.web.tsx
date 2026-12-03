// Web: Privy when EXPO_PUBLIC_PRIVY_APP_ID is set (email or Google; Privy makes the player's Base wallet on first login
// and signs inside its own frame, so the key never reaches this app). Without a Privy app, a browser wallet already on
// Base (Coinbase Wallet, MetaMask) signs instead. The wallet only ever holds USDC: Clashy's relay pays the gas.
// EXPO_PUBLIC_CLASHY_DEV_WALLET=1 swaps both for a device test key (automated browser tests on the local fork).
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { PrivyProvider, usePrivy, useWallets, useFundWallet } from '@privy-io/react-auth';
import { createWalletClient, custom, getAddress, type Address, type EIP1193Provider } from 'viem';
import { IS_MAINNET, REAL_MONEY, getInfo, readGeo, type WalletSigner } from './client';
import { checkBaseAccountRegion } from './play-access';
import { sendCallsVia } from './base-account';
import { DeviceWallet, WalletCtx, useWallet, type WalletState } from './walletCore';

export { useWallet };
const APP_ID = process.env.EXPO_PUBLIC_PRIVY_APP_ID;
/** The device test key: never on Base mainnet, whatever the build flag says. */
const DEV = process.env.EXPO_PUBLIC_CLASHY_DEV_WALLET === '1' && !IS_MAINNET;

/** A signer over any EIP-1193 provider (Privy's embedded wallet or a browser wallet). */
function providerSigner(provider: EIP1193Provider, address: Address, kind: WalletSigner['kind'], label: string, authToken?: () => Promise<string | null>): WalletSigner {
  const w = createWalletClient({ account: address, transport: custom(provider) });
  return {
    address, kind, label, authToken,
    signTypedData: (td) => w.signTypedData({ account: address, ...(td as object) } as never),
    signMessage: (message) => w.signMessage({ account: address, message }),
    sendTransaction: async (call) => {
      const { chainId } = await getInfo();
      if (chainId === 8453) checkBaseAccountRegion(await readGeo());
      await w.switchChain({ id: chainId });
      return w.sendTransaction({ account: address, chain: null, ...call, chainId } as never);
    },
  };
}

function PrivyBridge({ children }: { children: ReactNode }) {
  const { ready, authenticated, user, login, logout, getAccessToken, exportWallet } = usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const { fundWallet } = useFundWallet();
  const [signer, setSigner] = useState<WalletSigner | null>(null);
  // the embedded wallet Privy made for this user, or the Base Account they signed in with (never another extension)
  const wallet = wallets.find((w) => w.walletClientType === 'privy') ?? wallets.find((w) => w.walletClientType === 'base_account');
  useEffect(() => {
    let alive = true;
    if (!wallet || !user) { setSigner(null); return; }
    wallet.getEthereumProvider().then((p) => {
      if (!alive) return;
      const address = getAddress(wallet.address);
      if (wallet.walletClientType === 'base_account') {
        const s = providerSigner(p as EIP1193Provider, address, 'base_account', 'Base Account', () => getAccessToken());
        setSigner({ ...s, sendCalls: async (calls) => {
          const { chainId } = await getInfo();
          if (chainId === 8453) checkBaseAccountRegion(await readGeo());
          return sendCallsVia(p as EIP1193Provider, address, chainId, calls);
        } });
      } else setSigner(providerSigner(p as EIP1193Provider, address, 'privy', user.email?.address ?? user.google?.email ?? 'Privy wallet', () => getAccessToken()));
    }).catch(() => alive && setSigner(null));
    return () => { alive = false; };
  }, [wallet?.address, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const state = useMemo<WalletState>(() => {
    if (!ready) return { status: 'loading', signer: null };
    if (!authenticated || !user) return { status: 'out', signer: null, login };
    if (!wallet || !signer) return { status: walletsReady ? 'creating' : 'loading', signer: null, logout };
    // buying USDC (real money) only on a real-money mainnet build; never on the fork
    const addFunds = !REAL_MONEY ? undefined : () => { fundWallet({ address: wallet.address, options: { asset: 'USDC' } } as never).catch(() => {}); };
    return { status: 'in', signer, logout, addFunds, exportKey: () => { exportWallet({ address: wallet.address }).catch(() => {}); } };
  }, [ready, authenticated, user, wallet, signer, walletsReady, login, logout, exportWallet, fundWallet]);
  return <WalletCtx.Provider value={state}>{children}</WalletCtx.Provider>;
}

/** No Privy app: a browser wallet already on Base (window.ethereum), connected on tap. */
function InjectedWallet({ children }: { children: ReactNode }) {
  const eth = (globalThis as { ethereum?: EIP1193Provider & { isCoinbaseWallet?: boolean; isMetaMask?: boolean } }).ethereum;
  const [state, setState] = useState<WalletState>({ status: 'loading', signer: null });
  useEffect(() => {
    if (!eth) {
      setState({ status: 'setup', signer: null, error: 'Setup required: EXPO_PUBLIC_PRIVY_APP_ID (Clashy\'s Privy app) for email sign-in, or a browser wallet on Base such as Coinbase Wallet' });
      return;
    }
    const name = eth.isCoinbaseWallet ? 'Coinbase Wallet' : eth.isMetaMask ? 'MetaMask' : 'Browser wallet';
    const use = (accts: readonly string[]) => setState(accts[0]
      ? { status: 'in', signer: providerSigner(eth, getAddress(accts[0]), 'injected', name) }
      : { status: 'out', signer: null, login: () => { eth.request({ method: 'eth_requestAccounts' }).then(use).catch(() => {}); } });
    eth.request({ method: 'eth_accounts' }).then(use).catch(() => use([]));
  }, [eth]);
  return <WalletCtx.Provider value={state}>{children}</WalletCtx.Provider>;
}

/** Server render and first paint: no wallet yet (it needs the browser), so the wallet reads as loading. */
function Loading({ children }: { children: ReactNode }) {
  return <WalletCtx.Provider value={{ status: 'loading', signer: null }}>{children}</WalletCtx.Provider>;
}

export function ClashyWallet({ children }: { children: ReactNode }) {
  // Privy only runs in the browser: mount it after hydration, never in Expo's server render
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
    if (DEV) console.info('Clashy: device test wallet (EXPO_PUBLIC_CLASHY_DEV_WALLET=1)');
  }, []);
  if (DEV) return <DeviceWallet>{children}</DeviceWallet>;
  if (!mounted) return <Loading>{children}</Loading>;
  if (!APP_ID) return <InjectedWallet>{children}</InjectedWallet>;
  return (
    <PrivyProvider
      appId={APP_ID}
      config={{
        // Sign in with Base: a Base Account (Coinbase's smart wallet) through Privy's wallet list
        loginMethods: ['email', 'google', 'wallet'],
        embeddedWallets: { ethereum: { createOnLogin: 'all-users' }, showWalletUIs: false },
        appearance: {
          theme: 'dark',
          accentColor: '#AB9FF2',
          walletChainType: 'ethereum-only',
          walletList: ['base_account'],
          landingHeader: 'Sign in to Clashy',
          loginMessage: REAL_MONEY ? '18+ only. By signing in you agree to the Terms. No ETH, no seed phrase: fees are on us.' : '18+ only. By signing in you agree to the Terms. Free to play on practice money.',
        },
      }}
    >
      <PrivyBridge>{children}</PrivyBridge>
    </PrivyProvider>
  );
}
