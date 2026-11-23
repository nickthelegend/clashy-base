// Public profile of any player: /u/<their Base address>. The same ProfileView as your own tab, read-only, with a
// Clash pill instead of Edit profile. Your own address opens your editable profile.
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';
import { ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getAddress, isAddress } from 'viem';
import { same } from '@/chain/client';
import { readProfile, usePoll } from '@/chain/social';
import { useSocialProfile } from '@/chain/social-api';
import { useWallet } from '@/chain/wallet';
import { useScreenTour } from '@/tour';
import { ART, BackBtn, Pending, Row } from '@/ui/kit';
import { ProfileView } from '@/ui/profile-view';
import { C, S } from '@/ui/tokens';

const back = () => (router.canGoBack() ? router.back() : router.replace('/'));

export default function PublicProfile() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const wallet = useWallet();
  const owner = useMemo(() => (id && isAddress(id, { strict: false }) ? getAddress(id) : null), [id]);
  const isMe = !!owner && !!wallet.signer && same(wallet.signer.address, owner);
  // The player tour (another player's profile only) waits for the two reads that move the header: their on-chain
  // profile (name, avatar) and their social profile (bio, link, follows). One read each; ProfileView keeps polling.
  const them = owner && !isMe && wallet.status !== 'loading' ? owner : null;
  const prof = usePoll(() => (them ? readProfile(them).then(() => them) : Promise.resolve(null)), 600_000, [them]);
  const soc = useSocialProfile(them, 0);
  const profRead = prof.status === 'error' || (prof.status === 'ready' && prof.data === them);
  useScreenTour('player', !!them && profRead && !soc.loading && (!!soc.data || !!soc.error));
  if (!owner)
    return (
      <ScrollView style={{ flex: 1, backgroundColor: C.bg }} contentContainerStyle={{ paddingTop: insets.top + 12, paddingHorizontal: S.gutter }}>
        <Row style={{ marginBottom: 14 }}><BackBtn onPress={back} /></Row>
        <Pending art={ART.emptySearch} title="No player at this address" body={`"${id ?? ''}" is not a Base address. Open a profile from the feed, a clash or the leaderboard.`} action="Go home" onAction={() => router.replace('/')} />
      </ScrollView>
    );
  return <ProfileView key={owner} owner={owner} isMe={isMe} onBack={back} />;
}
