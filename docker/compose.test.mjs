// Resolve both Compose files without a daemon, host .env, image pulls or wallet credentials.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const settings = Object.fromEntries([
  'CLASHY_RELAYER_KEY', 'CLASHY_KEEPER_KEY', 'CLASHY_SOCIAL_SECRET', 'EXPO_PUBLIC_PRIVY_APP_ID',
].map((k) => [k, 'config-test-only']));
settings.CLASHY_DOMAIN = 'clashy.invalid';
settings.CLASHY_BUILDER_CODE = 'bc_configtest';

function config(mainnet, env = settings) {
  const args = ['compose', '--env-file', '/dev/null', '-f', 'docker-compose.yml'];
  if (mainnet) args.push('-f', 'docker-compose.mainnet.yml');
  return spawnSync('docker', [...args, 'config', '--format', 'json'], {
    cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
  });
}

test('the default launch uses a fresh fork without demo activity or mainnet wallets', () => {
  const result = config(false, { ...settings, CLASHY_RPC: 'https://mainnet.base.org', CLASHY_DEPLOYMENT_NAME: 'base' });
  assert.equal(result.status, 0, result.stderr);
  const { services } = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(services).sort(), ['chain', 'deploy', 'relay', 'social', 'web']);
  assert.equal(services.relay.environment.CLASHY_RPC, 'http://chain:8762');
  assert.equal(services.relay.environment.CLASHY_DEPLOYMENT, '/app/deployments/fork.json');
  assert.equal(services.chain.environment.CLASHY_REPLAY_FORK, '0');
  assert.equal(services.relay.environment.CLASHY_REPLAY_FORK, '0');
  assert.ok(!('CLASHY_RELAYER_KEY' in services.relay.environment));
  assert.equal(services.relay.depends_on.deploy.condition, 'service_completed_successfully');
});

test('the opt-in archive launch gives the chain and the relay the same clock mode', () => {
  const result = config(false, { ...settings, CLASHY_REPLAY_FORK: '1' });
  assert.equal(result.status, 0, result.stderr);
  const { services } = JSON.parse(result.stdout);
  assert.equal(services.chain.environment.CLASHY_REPLAY_FORK, '1');
  assert.equal(services.relay.environment.CLASHY_REPLAY_FORK, '1');
});

test('mainnet launches HTTPS and builds the web app with only public settings', () => {
  const result = config(true, { ...settings, CLASHY_REPLAY_FORK: '1' });
  assert.equal(result.status, 0, result.stderr);
  const { name, services } = JSON.parse(result.stdout);
  assert.equal(name, 'clashy-mainnet');
  assert.deepEqual(Object.keys(services).sort(), ['caddy', 'relay', 'social', 'web']);
  assert.equal(services.relay.environment.CLASHY_DEPLOYMENT, '/app/deployments/base.json');
  const deployment = services.relay.volumes.find((v) => v.target === '/app/deployments/base.json');
  assert.ok(deployment.read_only && !deployment.bind.create_host_path);
  assert.equal(services.relay.environment.CLASHY_DESK_LIVE, '0');
  assert.equal(services.relay.environment.CLASHY_REPLAY_FORK, '0');
  assert.equal(services.web.build.args.NETWORK, 'mainnet');
  assert.equal(services.web.build.args.CLASHY_REAL_MONEY, '0');
  assert.equal(services.web.build.args.EXPO_PUBLIC_CLASHY_BUILDER_CODE, settings.CLASHY_BUILDER_CODE);
  assert.deepEqual(Object.keys(services.web.build.args).sort(), [
    'CLASHY_DOMAIN', 'CLASHY_PUBLIC_RPC', 'CLASHY_REAL_MONEY', 'EXPO_PUBLIC_CDP_PAYMASTER_URL',
    'EXPO_PUBLIC_CLASHY_BUILDER_CODE', 'EXPO_PUBLIC_PRIVY_APP_ID', 'NETWORK',
  ]);
  assert.equal(services.social.environment.CLASHY_ENV, 'production');
  assert.ok(!services.web.volumes?.length);
});

test('mainnet reports each missing required setting before starting services', () => {
  for (const name of ['CLASHY_DOMAIN', 'EXPO_PUBLIC_PRIVY_APP_ID', 'CLASHY_SOCIAL_SECRET', 'CLASHY_RELAYER_KEY', 'CLASHY_KEEPER_KEY']) {
    const result = config(true, { ...settings, [name]: '' });
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(name), result.stderr);
  }
});
