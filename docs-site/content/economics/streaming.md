---
description: How continuous payments work on For Rent signs.
---
# Streaming

For Rent signs are paid by streaming, which sends ETH continuously instead of in one payment. You choose a monthly rate and pay only for the time your message is on top. Streams run on [Superfluid](https://www.superfluid.finance).

## Example

Your rate is 0.1 ETH per month. Your message is on top for 10 days, then outbid.

| | Amount |
| --- | --- |
| You pay | About 0.033 ETH |
| The site receives 62% | About 0.020 ETH |
| The Revnet receives 38% | About 0.013 ETH |

After you are outbid, your stream stays open but is refunded in full. If the higher bidder leaves, your message can return to the top and payment resumes.

## What you need

- **ETHx.** This is ETH in a form that can be streamed. It converts one to one, and Markee converts it for you.
- **A refundable deposit.** The sign holds an amount equal to 4 hours of your rate. You can withdraw it after closing your stream.
- **A Superfluid buffer.** Superfluid also holds a small amount while a stream is open, and returns it when you close the stream.

## Keep your balance funded

Your stream continues until you stop it or your ETHx runs out. If it runs out, Superfluid closes the stream and you can lose the buffer. Add ETHx or stop the stream before that happens. Your [account page](https://www.markee.xyz/account) shows your open streams.

## Common questions

**Why do I see payments leaving my wallet when I am not on top?** The stream stays open so your bid remains active. A matching refund flows back at the same time.

**Why have my refunds not arrived?** Your wallet may not be connected to the refund pool. Markee shows a prompt to connect it, which takes one transaction. Refunds collect there until you do.

**Can I back more than one message?** One per sign from each wallet. You can stream to several signs at once.

**When do I receive MARKEE?** It is issued when your balance is settled, not every second. The amount depends on the rate at that time.
