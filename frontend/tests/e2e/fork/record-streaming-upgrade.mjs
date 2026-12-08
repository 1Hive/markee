// Records the live streaming beacon implementation into streaming-upgrade.json, which global-setup.ts
// installs on the fork (the pinned block predates it). Re-run after each streaming beacon upgrade:
//
//   node tests/e2e/fork/record-streaming-upgrade.mjs [rpc-url]
//
// The RPC defaults to Base's public endpoint: this reads public chain state only.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createPublicClient, http, parseAbi, toFunctionSelector } from 'viem'
import { base } from 'viem/chains'

const BEACON = '0x1359f5AaC7c9f939f5b418815Aa1cfbE66f86F1b'
// New For Rent boards come from this factory. The Coop pointed it at the beacon's forwarder after
// the replayed deployment, so its implementations are recorded too.
const FACTORY = '0x37f420fdE5c98e611EB7cb9b74ef579D84697039'
const factoryAbi = parseAbi(['function leaderboardImplementation() view returns (address)', 'function markeeImplementation() view returns (address)', 'function factoryAdmin() view returns (address)'])
const beaconAbi = parseAbi(['function implementation() view returns (address)', 'function isPausable(bytes4) view returns (bool)'])
const boardAbi = parseAbi(['function VERSION() view returns (string)'])
// Selectors added since the replayed deployment (board-beacons.json) whose pausable flag to mirror.
const NEW_SELECTORS = ['function createMarkeeAndStream(string,string,int96)']

const client = createPublicClient({ chain: base, transport: http(process.argv[2] || 'https://mainnet.base.org') })
const block = await client.getBlockNumber()
const implementation = await client.readContract({ address: BEACON, abi: beaconAbi, functionName: 'implementation', blockNumber: block })
const [version, code] = await Promise.all([
  client.readContract({ address: implementation, abi: boardAbi, functionName: 'VERSION', blockNumber: block }),
  client.getCode({ address: implementation, blockNumber: block }),
])
const pausable = []
for (const signature of NEW_SELECTORS) {
  const selector = toFunctionSelector(signature)
  if (await client.readContract({ address: BEACON, abi: beaconAbi, functionName: 'isPausable', args: [selector], blockNumber: block })) pausable.push(selector)
}
const [leaderboardImplementation, markeeImplementation, factoryAdmin] = await Promise.all(
  ['leaderboardImplementation', 'markeeImplementation', 'factoryAdmin'].map(functionName => client.readContract({ address: FACTORY, abi: factoryAbi, functionName, blockNumber: block })),
)
const factory = { address: FACTORY, admin: factoryAdmin, leaderboardImplementation, markeeImplementation }
const fixture = { beacon: BEACON, implementation, version, recordedAtBlock: Number(block), pausable, factory, code }
writeFileSync(join(import.meta.dirname, 'streaming-upgrade.json'), `${JSON.stringify(fixture, null, 2)}\n`)
console.log(`Recorded ${version} at ${implementation} (block ${block}, ${(code.length - 2) / 2} bytes, pausable: ${pausable.join(', ') || 'none'})`)
