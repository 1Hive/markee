import { test, expect, type Page } from '@playwright/test'
import { createPublicClient, encodeFunctionData, erc20Abi, http, parseEther, toHex, type Address, type Hex } from 'viem'
import { mnemonicToAccount } from 'viem/accounts'
import { StreamingLeaderboardABI } from '../../../lib/contracts/abis'
import { approvalHash, approvalModeMessage, approvalReviewMessage } from '../../../lib/moderation/approval-message'
import { CFA_FLOW_OPERATOR_ABI, CFA_FORWARDER_ABI, STREAMING_BASE, bufferFor, monthlyToRatePerSec, ratePerSecToMonthly } from '../../../lib/superfluid/streaming'
import { ANVIL, E2E_MNEMONIC } from './env'
import { E2E_ACCOUNT, E2E_OTHER as OTHER, TX_TIMEOUT, bidRent, isolateChain, openBuyModal, rpc } from './support'

const chain = createPublicClient({ transport: http(ANVIL) })
const ME = mnemonicToAccount(E2E_MNEMONIC)

// Pre-approval on a For Rent board, through the streaming page and modal: the owner switches it on,
// a buyer asks first and bids after approval, and text written straight to the contract (a streamed
// bid from another wallet, then a direct edit) is never shown.
isolateChain()

const FIRST = 'e2e first rent message'
const APPROVED = 'e2e approved rent message'
const BYPASS = 'e2e rent bypass message'
const EDIT = 'e2e unapproved rent edit'
let board = '' as Address

const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/approval/rent-${name}.png`, fullPage: true })
const now = () => Math.floor(Date.now() / 1000)
const messageField = (page: Page) => page.getByPlaceholder(/^Your message here\.\.\. \(\d+ bytes max\)$/)
const topMarkee = async () => (await chain.readContract({ address: board, abi: StreamingLeaderboardABI, functionName: 'topMarkee' }) as string).toLowerCase()

// A transaction sent straight to the chain, the way someone skipping the site would.
async function send(from: string, to: Address, data: Hex, value = 0n) {
  const hash = await rpc<Hex>('eth_sendTransaction', [{ from, to, data, ...(value ? { value: toHex(value) } : {}) }])
  const receipt = await chain.waitForTransactionReceipt({ hash })
  expect(receipt.status, `transaction to ${to} reverted`).toBe('success')
}

test('create a For Rent board, and switching approval on keeps its live message', async ({ page }) => {
  await page.goto('/create-a-markee')
  await page.getByPlaceholder('My Project').fill('E2E Rent Approval Board')
  await page.getByPlaceholder('0x... (receives ETH on Base Network)').fill(E2E_ACCOUNT)
  await page.getByText('For Rent', { exact: true }).first().click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Deploy Markee' }).click()
  await expect(page.getByText('Transaction confirmed')).toBeVisible({ timeout: TX_TIMEOUT })
  await page.getByRole('button', { name: 'Activate Markee →' }).click()
  await page.getByPlaceholder(/Your message here/).fill(FIRST)
  await page.getByRole('button', { name: 'MIN', exact: true }).click()
  await page.getByRole('button', { name: /Review Payment Info|Activate Markee/ }).last().click()
  const confirm = page.getByRole('button', { name: 'Confirm Payment' })
  if (await confirm.isVisible().catch(() => false)) await confirm.click()
  await expect(page.getByText('Success! Your Markee is Activated').first()).toBeVisible({ timeout: TX_TIMEOUT })

  const head = await chain.getBlockNumber()
  for (let n = head; n > head - 20n && !board; n--) {
    const block = await chain.getBlock({ blockNumber: n, includeTransactions: true })
    board = (block.transactions.findLast(t => t.from.toLowerCase() === E2E_ACCOUNT.toLowerCase())?.to ?? '') as Address
  }
  expect(board).toMatch(/^0x[0-9a-fA-F]{40}$/)

  const timestamp = now()
  const saved = await page.request.post('/api/boards/approval', { data: {
    board, owner: E2E_ACCOUNT, requireApproval: true, timestamp,
    signature: await ME.signMessage({ message: approvalModeMessage(board, true, timestamp) }),
  } })
  expect(await saved.json()).toEqual({ requireApproval: true })
  expect(await (await page.request.get(`/api/boards/approval?board=${board}`)).json()).toEqual({ requireApproval: true, lastApproved: { message: FIRST, name: '' } })

  await page.goto(`/markee/${board}`)
  await expect(page.getByText(FIRST).first()).toBeVisible({ timeout: TX_TIMEOUT })
  await expect(page.getByText('Message not approved')).toHaveCount(0)
  await shot(page, '01-board-keeps-live-message')
})

test('the rent modal asks for approval where the bid button would be', async ({ page }) => {
  // A wallet streams to one message per board, so the creator stops the activation stream to bid again.
  await send(E2E_ACCOUNT, STREAMING_BASE.cfaForwarder, encodeFunctionData({ abi: CFA_FORWARDER_ABI, functionName: 'setFlowrate', args: [STREAMING_BASE.ethx, board, 0n] }))

  // The modal's main button asks for approval until the message is approved, so no bid can be sent.
  await openBuyModal(page, board)
  await messageField(page).fill(APPROVED)
  const request = page.getByRole('button', { name: 'Request approval' })
  await expect(request).toBeInViewport({ ratio: 1, timeout: TX_TIMEOUT })
  await expect(page.getByRole('button', { name: /^(Buy Message|Deposit .+ and Buy)$/ })).toHaveCount(0)
  await expect(page.getByText('This Markee reviews messages before purchase. Requesting is free.')).toBeVisible()
  await shot(page, '02-modal-needs-approval')

  await request.click()
  await expect(page.getByRole('button', { name: 'Waiting for approval' })).toBeDisabled({ timeout: TX_TIMEOUT })
  await expect(page.getByText('Waiting for a moderator.')).toBeVisible()
  await shot(page, '03-request-sent')
})

test('after approval the streamed bid goes through and the message shows', async ({ page }) => {
  const timestamp = now()
  const hash = approvalHash(APPROVED, '')
  const reviewed = await page.request.post('/api/moderation/requests/review', { data: {
    board, requester: E2E_ACCOUNT, hash, action: 'approve', moderator: E2E_ACCOUNT, timestamp,
    signature: await ME.signMessage({ message: approvalReviewMessage(board, E2E_ACCOUNT, hash, 'approve', timestamp) }),
  } })
  expect((await reviewed.json()).request.state).toBe('approved')

  await openBuyModal(page, board)
  await messageField(page).fill(APPROVED)
  await expect(page.getByText(/^Approved\. You can pay for this message/)).toBeVisible({ timeout: TX_TIMEOUT })
  await expect(page.getByRole('button', { name: /^(Buy Message|Deposit .+ and Buy)$/ })).toBeInViewport({ ratio: 1 })
  await shot(page, '04-modal-approved')

  await bidRent(page, board, APPROVED, { monthly: '0.002' })
  await page.goto(`/markee/${board}`)
  await expect(page.getByText(APPROVED).first()).toBeVisible({ timeout: TX_TIMEOUT })
  await expect(page.getByText('Message not approved')).toHaveCount(0)
  await shot(page, '05-board-shows-approved')
})

test('a streamed bid sent straight to the contract is never shown', async ({ page }) => {
  const leader = await topMarkee()
  const rate = monthlyToRatePerSec(parseEther('0.05'))
  await rpc('anvil_setBalance', [OTHER, toHex(parseEther('10'))])
  await send(OTHER, STREAMING_BASE.cfaForwarder, encodeFunctionData({ abi: CFA_FLOW_OPERATOR_ABI, functionName: 'updateFlowOperatorPermissions', args: [STREAMING_BASE.ethx, board, 1, rate] }))
  await send(OTHER, STREAMING_BASE.ethx, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [board, bufferFor(rate)] }))
  await send(OTHER, board, encodeFunctionData({ abi: StreamingLeaderboardABI, functionName: 'createMarkeeAndStream', args: [BYPASS, 'Mallory', rate] }), ratePerSecToMonthly(rate) * 3n)
  await expect.poll(topMarkee, { timeout: TX_TIMEOUT }).not.toBe(leader)

  // The sign keeps the last approved message, and the bypasser's own row says it is not approved.
  await page.goto(`/markee/${board}`)
  await expect(page.getByText('Message not approved').first()).toBeVisible({ timeout: TX_TIMEOUT })
  await expect(page.getByText(APPROVED)).toHaveCount(2)
  await expect(page.getByText(BYPASS)).toHaveCount(0)
  await expect(page.getByText('Mallory')).toHaveCount(0)
  await shot(page, '06-board-after-bypass')

  await page.getByRole('button', { name: 'Buy a New Message' }).click()
  await expect(page.getByText('Message not approved')).toHaveCount(2, { timeout: TX_TIMEOUT })
  await expect(page.getByText(BYPASS)).toHaveCount(0)
  await messageField(page).fill('e2e another rent message')
  await expect(page.getByRole('button', { name: 'Request approval' })).toBeInViewport({ ratio: 1 })
  await shot(page, '07-modal-list-after-bypass')
})

test('an edit sent straight to the contract keeps showing the approved text', async ({ page }) => {
  const mine = await chain.readContract({ address: board, abi: StreamingLeaderboardABI, functionName: 'backerMarkee', args: [E2E_ACCOUNT as Address] }) as Address
  await send(E2E_ACCOUNT, board, encodeFunctionData({ abi: StreamingLeaderboardABI, functionName: 'updateMessage', args: [mine, EDIT] }))

  await page.goto(`/markee/${board}`)
  await expect(page.getByText(APPROVED).first()).toBeVisible({ timeout: TX_TIMEOUT })
  await expect(page.getByText(APPROVED)).toHaveCount(2)
  await expect(page.getByText(EDIT)).toHaveCount(0)
  await shot(page, '08-board-after-unapproved-edit')
})
