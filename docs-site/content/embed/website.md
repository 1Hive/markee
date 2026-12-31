---
description: How to display a Markee on a website.
---
# Add Markee to a website

A Markee can be added to any website whose code you can edit. You need an [activated Markee](../raise-funding.md) first.

## Steps

1. Find your Markee on your [account page](https://www.markee.xyz/account) and choose Website.
2. Choose your [moderation rules](moderation.md).
3. Copy the prompt into your coding assistant, which builds a sign to match your site. To write the code yourself, use the [SDK](sdk.md).
4. Deploy your site.
5. Enter your page URL in the embed panel to verify it.

## Verification

Markee looks for your board address in the HTML your server returns. If your sign is added by JavaScript after the page loads, include this marker in the HTML:

```html
<span hidden data-markee-address="0xYOUR_BOARD_ADDRESS"></span>
```

Verification fails if:

- the URL is not public, does not use HTTPS or redirects
- the marker is missing from the server's response
- you are not connected with the board admin's wallet

## Embed API

This endpoint returns the current top message as JSON. It needs no API key and is cached for 60 seconds.

```js
const res = await fetch('https://www.markee.xyz/api/embed/0xYOUR_BOARD_ADDRESS');
const { message, name, flagged } = await res.json();
```

If `flagged` is true, the message is hidden by moderation and its text is empty.
