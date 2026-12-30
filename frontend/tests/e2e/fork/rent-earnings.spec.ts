import { test, expect } from '@playwright/test'
import { createPublicClient, encodeFunctionData, erc20Abi, http, parseAbi, type Address, type Hex } from 'viem'
import { STREAMING_BASE } from '../../../lib/superfluid/streaming'
import { ANVIL } from './env'
import { BOARDS, E2E_ACCOUNT, TX_TIMEOUT, isolateChain, rpc } from './support'

const chain = createPublicClient({ transport: http(ANVIL) })
const ETHX = STREAMING_BASE.ethx as Address
const BOARD = BOARDS.rentWithWinner
const BOARD_ABI = parseAbi(['function admin() view returns (address)', 'function setBeneficiaryAddress(address)'])
const ethxBalance = () => chain.readContract({ address: ETHX, abi: erc20Abi, functionName: 'balanceOf', args: [E2E_ACCOUNT] })

// The board's admin names the E2E wallet as beneficiary, which starts streaming its rent to it.
isolateChain()

test.beforeAll(async () => {
  const admin = await chain.readContract({ address: BOARD, abi: BOARD_ABI, functionName: 'admin' })
  await rpc('anvil_impersonateAccount', [admin])
  await rpc('anvil_setBalance', [admin, '0xde0b6b3a7640000'])
  const hash = await rpc<Hex>('eth_sendTransaction', [{ from: admin, to: BOARD, data: encodeFunctionData({ abi: BOARD_ABI, functionName: 'setBeneficiaryAddress', args: [E2E_ACCOUNT] }) }])
  expect((await chain.waitForTransactionReceipt({ hash })).status).toBe('success')
  await rpc('anvil_stopImpersonatingAccount', [admin])
  await rpc('evm_increaseTime', [3600])
  await rpc('evm_mine')
})

test('the sign page links its beneficiary to their earnings', async ({ page }) => {
  await page.goto(`/markee/${BOARD}`)
  const link = page.getByRole('link', { name: /This Markee pays your wallet/ })
  await expect(link).toBeVisible({ timeout: TX_TIMEOUT })
  await expect(link).toHaveAttribute('href', '/account?section=creator')
})

test('a beneficiary sees the board paying it and withdraws streamed ETHx as ETH', async ({ page }) => {
  await page.goto('/account?section=creator')
  const card = page.getByRole('region', { name: 'Your Balance' })
  const withdraw = card.getByRole('button', { name: 'Withdraw', exact: true })
  await expect(withdraw).toBeEnabled({ timeout: TX_TIMEOUT })
  // The Markee list starts collapsed.
  await expect(card.locator(`a[href="/markee/${BOARD}" i]`)).toHaveCount(0)
  await card.getByRole('button', { name: /Show Markees/ }).click()
  await expect(card.locator(`a[href="/markee/${BOARD}" i]`).first()).toBeVisible()

  const ethxBefore = await ethxBalance()
  const ethBefore = await chain.getBalance({ address: E2E_ACCOUNT })
  expect(ethxBefore).toBeGreaterThan(0n)
  await withdraw.click()
  await card.getByRole('button', { name: 'Max', exact: true }).click()
  await card.getByRole('button', { name: 'Withdraw', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Withdrew .+ ETH$/ })).toBeVisible({ timeout: TX_TIMEOUT })

  expect(await ethxBalance()).toBeLessThan(ethxBefore)
  const head = await chain.getBlock({ includeTransactions: true })
  const tx = head.transactions.find(t => t.from.toLowerCase() === E2E_ACCOUNT.toLowerCase())
    ?? (await chain.getBlock({ blockNumber: head.number - 1n, includeTransactions: true })).transactions.find(t => t.from.toLowerCase() === E2E_ACCOUNT.toLowerCase())
  const receipt = await chain.getTransactionReceipt({ hash: tx!.hash })
  const gas = receipt.gasUsed * receipt.effectiveGasPrice + BigInt((receipt as unknown as { l1Fee?: bigint }).l1Fee ?? 0n)
  expect(await chain.getBalance({ address: E2E_ACCOUNT })).toBeGreaterThan(ethBefore - gas)
})
