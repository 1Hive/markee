# docs.markee.xyz

Markdown in `content/`, static HTML out. Two dependencies, no framework.

| Path | What it is |
| --- | --- |
| `content/*.md` | The pages |
| `content/SUMMARY.md` | The sidebar and page order |
| `content/images/` | Images |
| `theme/` | Styles, script and logo |
| `build.mjs` | The build |

```sh
npm ci
npm run dev     # http://localhost:4000, rebuilds on save
npm run build   # writes dist/, fails on broken links
```

To change a page, see [Edit these docs](content/contribute.md).

## Deployment (one-time setup)

1. In Vercel, import `1Hive/markee` as a **new** project. Keep the existing app project as it is.
2. Set Root Directory to `docs-site` and Production Branch to `main`. `vercel.json` sets the rest.
3. Under Settings > Domains, add `docs.markee.xyz`. Vercel shows the DNS record to create, usually a CNAME named `docs`, at whoever hosts DNS for `markee.xyz`.
4. In GitHub, make the `Docs / build` check and one approving review required on `main`.

After that, each merge to `main` that touches `docs-site/` publishes the site. Pull requests get a preview, and Vercel asks a team member to authorize previews from forks.

Raw HTML in pages is shown as text, never run, because pages come from outside contributors. Review changes to `build.mjs`, `theme/` and `package.json` as code.
