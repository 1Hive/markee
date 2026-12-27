import { test, expect, type Page } from '@playwright/test'
import { createPublicClient, decodeFunctionData, encodeFunctionData, http, parseAbi, type Address, type Hex } from 'viem'
import { ANVIL } from './env'
import { E2E_ACCOUNT, TX_TIMEOUT, isolateChain, rpc } from './support'

const chain = createPublicClient({ transport: http(ANVIL) })
const BOARD_ABI = parseAbi([
  'function createMarkeeAndStream(string,string,int96) payable returns (address)',
  'function VERSION() view returns (string)',
  'function backerMarkee(address) view returns (address)',
  'function poolOf(address) view returns (address)',
])
const GDA = '0xfE6c87BE05feDB2059d2EC41bA0A09826C9FD7aa' as Address
const GDA_FORWARDER = '0x6DA13Bde224A05a288748d857b9e7DDEffd1dE08' as Address
const GDA_FORWARDER_ABI = parseAbi([
  'function isMemberConnected(address pool, address member) view returns (bool)',
  'function connectPool(address pool, bytes userData) returns (bool)',
])
const GDA_PERMISSION_ABI = parseAbi(['function setConnectPermission(bool allow)'])

// The E2E wallet's most recent transaction, searching back from the head of the fork.
async function lastTransactionFromWallet(matches: (tx: { to: Address | null; input: Hex }) => boolean = () => true) {
  const head = await chain.getBlockNumber()
  for (let n = head; n > head - 20n; n--) {
    const block = await chain.getBlock({ blockNumber: n, includeTransactions: true })
    const tx = block.transactions.findLast(t => t.from.toLowerCase() === E2E_ACCOUNT.toLowerCase() && matches(t))
    if (tx) return tx
  }
  throw new Error('No recent transaction from the E2E wallet')
}

const isCreateAndStream = (tx: { input: Hex }) => {
  try { return decodeFunctionData({ abi: BOARD_ABI, data: tx.input }).functionName === 'createMarkeeAndStream' } catch { return false }
}

async function createRentBoardAndActivate(page: Page, boardName: string, message: string) {
  await page.goto('/create-a-markee')
  await page.getByPlaceholder('My Project').fill(boardName)
  await page.getByPlaceholder('0x... (receives ETH on Base Network)').fill(E2E_ACCOUNT)
  await page.getByText('For Rent', { exact: true }).first().click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Deploy Markee' }).click()
  await expect(page.getByText('Transaction confirmed')).toBeVisible({ timeout: TX_TIMEOUT })

  // Activate: the first message, streamed at the board minimum.
  await page.getByRole('button', { name: 'Activate Markee →' }).click()
  await page.getByPlaceholder(/Your message here/).fill(message)
  await page.getByRole('button', { name: 'MIN', exact: true }).click()
  await page.getByRole('button', { name: /Review Payment Info|Activate Markee/ }).last().click()
  const confirm = page.getByRole('button', { name: 'Confirm Payment' })
  if (await confirm.isVisible().catch(() => false)) await confirm.click()
}

// Creating a For Rent board and activating it with the first streamed message.
isolateChain()

test('create a For Rent board and activate it', async ({ page }) => {
  await createRentBoardAndActivate(page, 'E2E Rent Board', 'e2e first rent message')
  await expect(page.getByText('Success! Your Markee is Activated').first()).toBeVisible({ timeout: TX_TIMEOUT })
  await expect(page.getByText('Connect Refunds', { exact: true })).toHaveCount(0)

  // A new board routes through the streaming beacon, which global-setup upgrades to the live
  // implementation: activation is the one-transaction purchase, not createMarkee then a stream.
  const tx = await lastTransactionFromWallet()
  const board = tx.to as Address
  expect(await chain.readContract({ address: board, abi: BOARD_ABI, functionName: 'VERSION' })).toBe('streaming-1.2.0')
  expect(decodeFunctionData({ abi: BOARD_ABI, data: tx.input }).functionName).toBe('createMarkeeAndStream')
  expect((await chain.getTransactionReceipt({ hash: tx.hash })).status).toBe('success')
})

// Superfluid skips createMarkee's autoconnect for an account that opted out (or has no free slot), so
// the modal lists a Connect Refunds step up front and asks the wallet to connect once the purchase lands.
test('activating from a wallet that opted out of autoconnect connects its refunds in the modal', async ({ page }) => {
  const optOut = await rpc<Hex>('eth_sendTransaction', [{
    from: E2E_ACCOUNT, to: GDA, data: encodeFunctionData({ abi: GDA_PERMISSION_ABI, functionName: 'setConnectPermission', args: [false] }),
  }])
  expect((await chain.waitForTransactionReceipt({ hash: optOut })).status).toBe('success')

  await createRentBoardAndActivate(page, 'E2E Rent Board Refunds', 'e2e rent message, refunds connected')
  await expect(page.getByText('Connect Refunds', { exact: true })).toBeVisible({ timeout: TX_TIMEOUT })
  await expect(page.getByText('Success! Your Markee is Activated').first()).toBeVisible({ timeout: TX_TIMEOUT })

  const purchase = await lastTransactionFromWallet(isCreateAndStream)
  const board = purchase.to as Address
  const markee = await chain.readContract({ address: board, abi: BOARD_ABI, functionName: 'backerMarkee', args: [E2E_ACCOUNT] })
  const pool = await chain.readContract({ address: board, abi: BOARD_ABI, functionName: 'poolOf', args: [markee] })
  expect(await chain.readContract({ address: GDA_FORWARDER, abi: GDA_FORWARDER_ABI, functionName: 'isMemberConnected', args: [pool, E2E_ACCOUNT] })).toBe(true)
  const connect = await lastTransactionFromWallet()
  expect(connect.to?.toLowerCase()).toBe(GDA_FORWARDER.toLowerCase())
  expect(decodeFunctionData({ abi: GDA_FORWARDER_ABI, data: connect.input }).functionName).toBe('connectPool')
})
