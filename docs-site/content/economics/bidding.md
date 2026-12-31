---
description: How messages are ranked and what it takes to be shown.
---
# Bidding

Each Markee has a leaderboard, and the top message is shown. Messages compete only with others on the same Markee.

## How messages are ranked

| Type | Ranked by | To take the top spot |
| --- | --- | --- |
| For Sale | Total ETH ever paid to the message | Beat the top message's total |
| For Rent | Combined monthly rate of its active streams | Beat the top message's rate |

Matching is not enough. A new bid must be higher.

## For Sale example

| What happens | Message A total | Message B total | Shown |
| --- | --- | --- | --- |
| A pays 0.05 ETH | 0.05 | 0 | A |
| B pays 0.06 ETH | 0.05 | 0.06 | B |
| A adds 0.02 ETH | 0.07 | 0.06 | A |

Totals never reset, so A paid only 0.02 ETH to return to the top. A message stays up until another one passes it.
