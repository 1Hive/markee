---
description: Display your Markee on a website and verify it.
---
# Add Markee to a website

You can add a Markee to any website whose code you can edit. [Create and activate your Markee](../raise-funding.md) first.

## Steps

1. On your [account page](https://www.markee.xyz/account), select your Markee, then "Add to Your Site" and Website.
2. Choose your [moderation rules](moderation.md).
3. Copy the prompt into your coding assistant, which builds a sign to match your site. To write the code yourself, use the [SDK](sdk.md).
4. Deploy your site.
5. Enter your page address and select "Verify".

## Verification

Markee looks for your Markee address in the HTML your server returns. If your sign is added by JavaScript after the page loads, include this marker in the HTML:

```html
<span hidden data-markee-address="0xYOUR_BOARD_ADDRESS"></span>
```

The page must be public, use HTTPS and load without redirecting.

## Show the message yourself

This endpoint returns the current top message as JSON. It needs no API key and is cached for 60 seconds.

```js
const res = await fetch('https://www.markee.xyz/api/embed/0xYOUR_BOARD_ADDRESS');
const { message, name, flagged } = await res.json();
```

If `flagged` is true, moderation has hidden the message and its text is empty.
