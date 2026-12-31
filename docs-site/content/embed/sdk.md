---
description: A JavaScript package for adding Markee to an app.
---
# Markee SDK

The Markee SDK displays a sign and its payment window in a React or plain JavaScript app.

## Install

```sh
npm install @markee_team/sdk@latest
```

Commit your lockfile. React 18 or 19 is only needed for the React entry point. No API key is required.

## Set the board address

The SDK connects to an existing [Markee](../raise-funding.md). Copy the address after `/markee/` in your Markee's page URL.

```ts
const placement = {
  kind: 'board',
  chainId: 8453,
  address: '0xYOUR_BOARD_ADDRESS',
} as const;
```

The SDK reads the board's strategy and shows the matching For Sale or For Rent flow.

## React

`MarkeeSign` shows the current winner and opens the payment modal when clicked.

```tsx
import { MarkeeSign } from '@markee_team/sdk/react';

<MarkeeSign placement={placement} />
```

To control the modal yourself, pair the sign with `MarkeeModal`:

```tsx
'use client';

import { useState } from 'react';
import { MarkeeModal, MarkeeSign } from '@markee_team/sdk/react';

const placement = {
  kind: 'board',
  chainId: 8453,
  address: '0xYOUR_BOARD_ADDRESS',
} as const;

export function Sign() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <MarkeeSign placement={placement} onOpen={() => setOpen(true)} />
      <MarkeeModal
        open={open}
        onClose={() => setOpen(false)}
        placement={placement}
        onEvent={event => {
          if (event.type === 'confirmed') console.log('Payment confirmed');
        }}
      />
    </>
  );
}
```

## Plain JavaScript

```ts
import { createMarkee } from '@markee_team/sdk';

const markee = createMarkee({
  onEvent: event => {
    if (event.type === 'confirmed') refreshYourApp();
  },
});

markee.open({ placement });
```

## Theme

Pass `theme` to any component. Colors and radii are optional.

```ts
const theme = {
  mode: 'system',
  fontFamily: '"DM Sans", system-ui, sans-serif',
  radius: 16,
  colors: { primary: '#743a84', primaryText: '#ffffff' },
} as const;
```

## Moderation

Flagged messages are withheld from the sign. Scam and phishing checks always run, and you can choose the other [rules](moderation.md):

```ts
const moderation = {
  version: 1,
  rules: { profanity: true, links: false, addresses: false, ens: false },
} as const;
```

Pass `moderation` to the sign, modal or `createMarkee`.

## Confirming payments

Only a `confirmed` event means Markee verified the payment. A wallet batch ID alone does not.

## More

The [SDK README](https://github.com/1Hive/markee/tree/main/packages/sdk#readme) covers wallet adapters, payment recovery, multi-community platforms and the headless client. The [ConnectKit example](https://github.com/1Hive/markee/tree/main/examples/connectkit) is a complete app.
