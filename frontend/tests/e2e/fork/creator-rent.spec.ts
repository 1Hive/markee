import { test, expect } from '@playwright/test'
import { createPublicClient, decodeFunctionData, http, parseAbi, type Address } from 'viem'
import { ANVIL } from './env'
import { E2E_ACCOUNT, TX_TIMEOUT, isolateChain } from './support'

const chain = createPublicClient({ transport: http(ANVIL) })
const BOARD_ABI = parseAbi(['function createMarkeeAndStream(string,string,int96) payable returns (address)', 'function VERSION() view returns (string)'])

// The E2E wallet's most recent transaction, searching back from the head of the fork.
async function lastTransactionFromWallet() {
  const head = await chain.getBlockNumber()
  for (let n = head; n > head - 20n; n--) {
    const block = await chain.getBlock({ blockNumber: n, includeTransactions: true })
    const tx = block.transactions.findLast(t => t.from.toLowerCase() === E2E_ACCOUNT.toLowerCase())
    if (tx) return tx
  }
  throw new Error('No recent transaction from the E2E wallet')
}

// Creating a For Rent board and activating it with the first streamed message.
isolateChain()

test('create a For Rent board and activate it', async ({ page }) => {
  await page.goto('/create-a-markee')
  await page.getByPlaceholder('My Project').fill('E2E Rent Board')
  await page.getByPlaceholder('0x... (receives ETH on Base Network)').fill(E2E_ACCOUNT)
  await page.getByText('For Rent', { exact: true }).first().click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Deploy Markee' }).click()
  await expect(page.getByText('Transaction confirmed')).toBeVisible({ timeout: TX_TIMEOUT })

  // Activate: the first message, streamed at the board minimum.
  await page.getByRole('button', { name: 'Activate Markee →' }).click()
  await page.getByPlaceholder(/Your message here/).fill('e2e first rent message')
  await page.getByRole('button', { name: 'MIN', exact: true }).click()
  await page.getByRole('button', { name: /Review Payment Info|Activate Markee/ }).last().click()
  const confirm = page.getByRole('button', { name: 'Confirm Payment' })
  if (await confirm.isVisible().catch(() => false)) await confirm.click()
  await expect(page.getByText('Success! Your Markee is Activated').first()).toBeVisible({ timeout: TX_TIMEOUT })

  // A new board routes through the streaming beacon, which global-setup upgrades to the live
  // implementation: activation is the one-transaction purchase, not createMarkee then a stream.
  const tx = await lastTransactionFromWallet()
  const board = tx.to as Address
  expect(await chain.readContract({ address: board, abi: BOARD_ABI, functionName: 'VERSION' })).toBe('streaming-1.2.0')
  expect(decodeFunctionData({ abi: BOARD_ABI, data: tx.input }).functionName).toBe('createMarkeeAndStream')
  expect((await chain.getTransactionReceipt({ hash: tx.hash })).status).toBe('success')
})
