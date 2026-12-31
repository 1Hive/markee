---
description: How messages are ranked and what it takes to be displayed.
---
# Bidding

Each sign has a leaderboard, and its top message is displayed. Messages compete only with others on the same sign.

## How messages are ranked

| Sign | Ranked by | To take the top spot |
| --- | --- | --- |
| For Sale | Total ETH ever paid to the message | Exceed the top message's total |
| For Rent | Combined monthly rate of its active streams | Exceed the top message's rate |

Matching the top message is not enough. A new bid must be higher.

## For Sale example

| Event | Message A | Message B | Displayed |
| --- | --- | --- | --- |
| A pays 0.05 ETH | 0.05 | 0 | A |
| B pays 0.06 ETH | 0.05 | 0.06 | B |
| A adds 0.02 ETH | 0.07 | 0.06 | A |

Totals never reset. A only had to pay the difference to return to the top.

## What this means for buyers

- **For Sale payments are final.** You are not refunded if you are outbid.
- **Your past payments keep counting.** Returning to the top costs only the gap, plus a little more.
- **Support can be pooled.** Several people can fund the same message.
- **There is no end date.** A message is displayed until another one passes it.
