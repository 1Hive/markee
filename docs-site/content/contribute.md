---
description: How to correct or add a page.
---
# Edit these docs

Every page is a Markdown file in the [Markee repository](https://github.com/1Hive/markee). Anyone can propose a change with a free GitHub account. Approved changes are published automatically.

## Change a page

1. Select "Edit this page on GitHub" at the bottom of the page. GitHub will offer to create a fork.
2. Make your change and select "Propose changes".
3. Open a pull request against `main` and explain the reason in the description.

A maintainer reviews it, and the site updates when it is merged. Comments on pull requests are limited to collaborators, so use [Discord](https://discord.gg/QtDMJsSDJK) for discussion.

## Add a page

1. Create a Markdown file in `docs-site/content/`.
2. Add it to `SUMMARY.md`, which sets the sidebar and page order.

Start from this template:

```md
---
description: One line on what this page covers.
---
# Page title

One or two sentences that answer the main question.

## First section

Details, in order of importance.
```

## Formatting

Use basic Markdown only: headings, paragraphs, lists, tables, links, images and code. HTML is shown as text. Save images in `docs-site/content/images/`. Link to pages and images with relative paths, such as `../buy-a-message.md` or `../images/name.png`.

## Writing style

- Answer the main question in the first two sentences.
- State facts plainly. Avoid promotion.
- Use short sentences and define terms once.
- Link to a source for numbers that change.

## Preview locally

```sh
cd docs-site
npm ci
npm run dev
```

Then open `http://localhost:4000`.
