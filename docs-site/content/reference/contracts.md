---
description: Addresses and structure of the Markee contracts.
---
# Contracts

All signs and messages are contracts on Base, chain ID 8453. MARKEE is also available on Ethereum, Arbitrum and Optimism.

## Addresses

| Contract | Address |
| --- | --- |
| MARKEE token | `0xF6627cF19317C33B457f77452876e6e297c4942F` |
| Cooperative multisig | `0xAf4401E765dFf079aB6021BBb8d46E53E27613DB` |
| Factory: websites | `0xD7363FED82eD7fd6663243DFD7E2647d6BF02711` |
| Factory: GitHub | `0xf1cd0906820c42fC50b225D9adF9F6961C79Ca00` |
| Factory: Superfluid | `0xf504274DbB1054aABB055076C0052806be9A810b` |
| Factory: For Sale | `0x048589C50bc1C6053cAC7B9d4463ddDc0973a06b` |

The factories listed are version 1.4 and create For Sale signs. The current list is kept in [`addresses.ts`](https://github.com/1Hive/markee/blob/main/frontend/lib/contracts/addresses.ts). Check it before sending funds to any address.

## Structure

1. A **factory** creates a leaderboard for each sign.
2. A **leaderboard** ranks the messages on that sign and accepts payments.
3. A **Markee** contract stores one message, its author, its owner and its total funding.

The rules for pricing are separate from the message, so a message can move to a new pricing model and keep its history.

Source code is on [GitHub](https://github.com/1Hive/markee/tree/main/contracts).
