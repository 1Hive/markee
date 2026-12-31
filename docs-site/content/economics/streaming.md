---
description: How For Rent works. You pay a monthly rate only while your message is on top.
---
# Streaming

On a For Rent Markee you choose a monthly rate and pay only for the time your message is on top. Payments stream every second using [Superfluid](https://www.superfluid.finance).

## Example

Your rate is 0.1 ETH per month. Your message is on top for 10 days, then outbid.

| | Amount |
| --- | --- |
| You pay | About 0.033 ETH |
| The site receives 62% | About 0.020 ETH |
| The Revnet receives 38% | About 0.013 ETH |

After you are outbid, your stream stays open and is refunded in full. If the higher bidder leaves, your message can return to the top and payment resumes.

## What you need

- **ETHx**, a form of ETH that can be streamed. It converts one to one, and Markee converts it for you.
- **A refundable deposit** equal to 4 hours of your rate, held by the Markee.
- **A Superfluid buffer**, a second small amount that is returned when you close the stream.

## Keep your balance funded

A stream runs until you stop it or your ETHx runs out. If it runs out, your bids are cancelled and you can lose the buffer. Your [account page](https://www.markee.xyz/account) shows how long your balance will last.

## When you receive MARKEE

MARKEE is issued when your payments are settled, not every second. A daily job does this and leaves very small balances for a later run. The amount depends on the rate at the time of settlement.

## Common questions

**Why is money leaving my wallet when I am not on top?** The stream stays open to keep your bid active. A matching refund flows back at the same time.

**Why have my refunds not arrived?** Your wallet may not be connected to the refund pool. See [Get money back](../manage-your-message.md#get-money-back).

**Can I back more than one message?** One per Markee from each wallet. You can stream to several Markees at once.
