import { test, expect, type Page } from '@playwright/test'
import { decodeFunctionResult, encodeFunctionData, parseAbi, parseEther, toHex } from 'viem'
import { observeMessage } from '../../../lib/moderation/queue'
import { E2E_ACCOUNT, E2E_OTHER as OTHER, TX_TIMEOUT, isolateChain, kv, openBuyModal, rpc } from './support'

const BOARD_ABI = parseAbi([
  'function getTopMarkees(uint256 limit) view returns (address[], uint256[])',
  'function createMarkee(string message, string name) payable returns (address)',
])

// Pre-approval on a For Sale board: the owner switches it on, a buyer asks first and pays after a
// moderator approves, and a message written straight to the contract never shows until approved.
isolateChain()

const FIRST = 'e2e first message'
const APPROVED = 'e2e approved message'
const BYPASS = 'e2e bypass message'
let board = ''

const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/approval/${name}.png`, fullPage: true })
const messageField = (page: Page) => page.getByPlaceholder(/^Your message here\.\.\. \(\d+ bytes max\)$/)

async function topMarkee(): Promise<string> {
  const data = await rpc<`0x${string}`>('eth_call', [{ to: board, data: encodeFunctionData({ abi: BOARD_ABI, functionName: 'getTopMarkees', args: [1n] }) }, 'latest'])
  return decodeFunctionResult({ abi: BOARD_ABI, functionName: 'getTopMarkees', data })[0][0].toLowerCase()
}

async function openDrawer(page: Page) {
  await page.goto('/account?section=creator')
  const row = page.locator('.acct-row', { hasText: 'example.com' })
  await expect(row).toBeVisible({ timeout: TX_TIMEOUT })
  await row.getByRole('button', { name: 'Manage' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  return page.getByRole('dialog')
}

test('create a For Sale board and activate it', async ({ page }) => {
  await page.goto('/create-a-markee')
  await page.getByPlaceholder('My Project').fill('E2E Approval Board')
  await page.getByPlaceholder('0x... (receives ETH on Base Network)').fill(E2E_ACCOUNT)
  await page.getByText('For Sale', { exact: true }).first().click()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Deploy Markee' }).click()
  await expect(page.getByText('Transaction confirmed')).toBeVisible({ timeout: TX_TIMEOUT })
  await page.getByRole('button', { name: 'Activate Markee →' }).click()
  await page.getByPlaceholder('Your message here...').fill(FIRST)
  await page.getByRole('button', { name: 'Review Payment Info' }).click()
  await page.getByRole('button', { name: /Confirm Payment|Activate Markee/ }).last().click()
  await page.waitForURL(/\/markee\/0x[0-9a-fA-F]{40}/, { timeout: TX_TIMEOUT })
  board = page.url().match(/0x[0-9a-fA-F]{40}/)![0]
  await kv(['SET', `oi:meta:${board.toLowerCase()}`, JSON.stringify({ verifiedUrls: ['https://example.com'], verifiedUrl: 'https://example.com', status: 'verified' })])
  await kv(['DEL', 'cache:forsale:leaderboards', 'sdk:snapshots:v1:listings:cache:forsale:leaderboards'])
})

test('the owner switches approval on and the live message stays', async ({ page }) => {
  // Two first loads on a cold fork (the dashboard listing, then the board page) can outlast one test budget.
  test.slow()
  const drawer = await openDrawer(page)
  const toggle = drawer.getByRole('switch', { name: "Approval Required: messages don't show until approved" })
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect(drawer.getByText('Messages that need approval show at the top of your moderation queue.')).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true', { timeout: TX_TIMEOUT })
  await expect(drawer.getByText('Messages that need approval show at the top of your moderation queue.')).toBeVisible()
  await shot(page, '01-owner-toggle-on')
  expect(await (await page.request.get(`/api/boards/approval?board=${board}`)).json()).toEqual({ requireApproval: true, lastApproved: { message: FIRST, name: '' } })

  await page.goto(`/markee/${board}`)
  await expect(page.getByText(FIRST).first()).toBeVisible({ timeout: TX_TIMEOUT })
  await shot(page, '02-board-keeps-live-message')
})

test('a buyer requests to buy a message, with no price, and changes it while it waits', async ({ page }) => {
  await openBuyModal(page, board)
  const dialog = page.getByRole('dialog', { name: 'Request to Buy a Message' })
  await expect(dialog).toBeVisible({ timeout: TX_TIMEOUT })
  await expect(page.getByRole('button', { name: 'Review Payment Info' })).toHaveCount(0)
  const send = dialog.getByRole('button', { name: 'Request to Buy' })
  await expect(send).toBeDisabled()
  await shot(page, '03-request-modal')

  await messageField(page).fill('e2e first draft')
  await send.click()
  await expect(dialog.getByText('Waiting for approval')).toBeVisible({ timeout: TX_TIMEOUT })
  await shot(page, '04-request-sent')

  await dialog.getByRole('button', { name: 'Change message' }).click()
  await messageField(page).fill(APPROVED)
  await send.click()
  await expect(dialog.getByText(APPROVED)).toBeVisible({ timeout: TX_TIMEOUT })
  await expect(dialog.getByText('e2e first draft')).toHaveCount(0)
  await shot(page, '05-request-changed')
})

test('the moderator approves the request from the top of the queue', async ({ page }) => {
  await page.goto('/account?section=creator')
  const request = page.locator('div', { hasText: APPROVED }).filter({ has: page.getByRole('button', { name: 'Reject' }) }).last()
  await expect(request.getByText('Approval Required')).toBeVisible({ timeout: TX_TIMEOUT })
  await shot(page, '06-queue-request')
  await request.getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Request approved' })).toBeVisible({ timeout: TX_TIMEOUT })
})

test('the buyer is told on the account page, pays, and the message shows', async ({ page }) => {
  await page.goto('/account')
  await expect(page.getByText('Approved Messages')).toBeVisible({ timeout: TX_TIMEOUT })
  await shot(page, '07-account-approved-notice')

  // The approved request opens the buy modal with its text locked, and no other messages to fund.
  await openBuyModal(page, board)
  await expect(messageField(page)).toHaveValue(APPROVED, { timeout: TX_TIMEOUT })
  await expect(messageField(page)).not.toBeEditable()
  await expect(page.getByText('Add funds to an existing message')).toHaveCount(0)
  await shot(page, '08-buy-modal-approved')
  await page.getByRole('button', { name: 'Review Payment Info' }).click()
  await page.getByRole('button', { name: 'Confirm Payment' }).click()
  await expect(page.getByText('Success! Your message is live')).toBeVisible({ timeout: TX_TIMEOUT })

  await page.goto(`/markee/${board}`)
  await expect(page.getByText(APPROVED).first()).toBeVisible({ timeout: TX_TIMEOUT })
  await shot(page, '09-board-shows-approved')
})

test('a message written straight to the contract is never shown', async ({ page }) => {
  const approvedLeader = await topMarkee()
  await rpc('anvil_setBalance', [OTHER, toHex(parseEther('10'))])
  await rpc('eth_sendTransaction', [{
    from: OTHER, to: board, value: toHex(parseEther('0.5')),
    data: encodeFunctionData({ abi: BOARD_ABI, functionName: 'createMarkee', args: [BYPASS, 'Mallory'] }),
  }])
  await expect.poll(topMarkee, { timeout: TX_TIMEOUT }).not.toBe(approvedLeader)
  const bypasser = await topMarkee()
  await kv(['DEL', 'cache:forsale:leaderboards', 'sdk:snapshots:v1:listings:cache:forsale:leaderboards'])

  // The sign keeps the last approved message, and the bypasser's own row says it is not approved.
  await page.goto(`/markee/${board}`)
  await expect(page.getByText('Message not approved').first()).toBeVisible({ timeout: TX_TIMEOUT })
  await expect(page.getByText(APPROVED)).toHaveCount(2)
  await expect(page.getByText(BYPASS)).toHaveCount(0)
  await expect(page.getByText('Mallory')).toHaveCount(0)
  await shot(page, '10-board-after-bypass')

  const listing = await (await page.request.get('/api/forsale/leaderboards?bust=1')).json()
  const row = listing.leaderboards.find((lb: { address: string }) => lb.address.toLowerCase() === board.toLowerCase())
  expect(row.topMarkeeAddress.toLowerCase()).toBe(bypasser)
  expect(row.topMessage).toBe(APPROVED)
  await page.getByRole('button', { name: 'Buy a New Message' }).click()
  const dialog = page.getByRole('dialog', { name: 'Request to Buy a Message' })
  await expect(dialog).toBeVisible({ timeout: TX_TIMEOUT })
  await expect(page.getByText(BYPASS)).toHaveCount(0)
  await messageField(page).fill('e2e another message')
  await expect(dialog.getByRole('button', { name: 'Request to Buy' })).toBeEnabled()
  await shot(page, '12-request-modal-after-bypass')

  const flagged = (await (await page.request.get('/api/moderation')).json()).flagged as string[]
  expect(flagged).not.toContain(`8453:${bypasser}`)
})

test('the moderator approves the published message and it shows', async ({ page }) => {
  const bypasser = await topMarkee()
  // The scan crawls every board on Base, which is too slow on a fork, so queue the message the way
  // its approval step would: same observeMessage(), same keys, marked as published without approval.
  const at = Math.floor(Date.now() / 1000)
  const item = { ...observeMessage(null, {
    markee: bypasser, board: board.toLowerCase(), message: BYPASS, name: 'Mallory', author: OTHER.toLowerCase(),
    blockNumber: BigInt(await rpc<string>('eth_blockNumber')).toString(), at,
  }, { flagged: { board: false, site: false }, preexisting: false })!, approval: 'missing' }
  await kv(['SET', `moderation:item:8453:${bypasser}`, JSON.stringify(item)])
  await kv(['ZADD', `moderation:pending:${board.toLowerCase()}`, at, bypasser])
  await kv(['SADD', `moderation:approval:unapproved:8453:${board.toLowerCase()}`, `8453:${bypasser}`])
  expect((await (await page.request.get('/api/moderation')).json()).flagged).toContain(`8453:${bypasser}`)

  await page.goto('/account?section=creator')
  // The Visible list below also names the message, with only a Flag button, so match the queue row by its Approve.
  const queued = page.locator('div', { hasText: BYPASS }).filter({ has: page.getByRole('button', { name: 'Approve' }) }).last()
  await expect(queued.getByText('Published without approval')).toBeVisible({ timeout: TX_TIMEOUT })
  await shot(page, '13-queue-published-without-approval')
  await queued.getByRole('button', { name: 'Approve' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Message approved' })).toBeVisible({ timeout: TX_TIMEOUT })
  expect((await (await page.request.get('/api/moderation')).json()).flagged).not.toContain(`8453:${bypasser}`)

  await page.goto(`/markee/${board}`)
  await expect(page.getByText(BYPASS).first()).toBeVisible({ timeout: TX_TIMEOUT })
  await shot(page, '14-board-shows-approved-bypass')
})
