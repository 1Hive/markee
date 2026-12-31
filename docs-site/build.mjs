// Builds docs.markee.xyz from content/*.md.
//   node build.mjs            static site in dist/
//   node build.mjs --serve    same, plus a local server that rebuilds on save
//   node build.mjs --single   the whole site as one file, preview.html
// SUMMARY.md is the sidebar. A broken link, a missing page or a page left out of SUMMARY.md fails the build.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, watch, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, posix, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import hljs from 'highlight.js'
import { Marked } from 'marked'

const ROOT = dirname(fileURLToPath(import.meta.url))
const at = (...p) => join(ROOT, ...p)
const read = (...p) => readFileSync(at(...p), 'utf8')

const SITE = 'https://docs.markee.xyz'
const APP = 'https://www.markee.xyz'
const REPO = 'https://github.com/1Hive/markee'
const EDIT = `${REPO}/edit/main/docs-site/content/`

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
// Repeats until nothing changes, so removing one tag cannot leave another behind.
const untag = html => {
  let out = html
  let before
  do {
    before = out
    out = out.replace(/<[^>]*>/g, '')
  } while (out !== before)
  return out
}
const plain = html => untag(html).replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e])
const slugify = s => plain(s).toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-')

const ICON = {
  github: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.7.5.5 5.7.5 12c0 5.1 3.3 9.4 7.9 10.9.6.1.8-.2.8-.6v-2c-3.2.7-3.9-1.5-3.9-1.5-.5-1.3-1.3-1.7-1.3-1.7-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.7 1.3 3.4 1 .1-.8.4-1.3.7-1.6-2.6-.3-5.2-1.3-5.2-5.7 0-1.3.4-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.1 0 0 1-.3 3.2 1.2a11 11 0 0 1 5.8 0c2.2-1.5 3.2-1.2 3.2-1.2.6 1.6.2 2.8.1 3.1.7.8 1.2 1.8 1.2 3.1 0 4.4-2.7 5.4-5.3 5.7.4.4.8 1.1.8 2.1v3.2c0 .3.2.7.8.6A11.5 11.5 0 0 0 12 .5z"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>',
  menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
}

// ── Content ─────────────────────────────────────────────────────────────────

function parseSummary() {
  const groups = []
  for (const line of read('content', 'SUMMARY.md').split('\n')) {
    const heading = line.match(/^##\s+(.+)/)
    const item = line.match(/^[*-]\s+\[(.+?)\]\((.+?\.md)\)/)
    if (heading) groups.push({ title: heading[1].trim(), pages: [] })
    else if (item) {
      if (!groups.length) groups.push({ title: '', pages: [] })
      groups.at(-1).pages.push({ label: item[1], file: item[2] })
    }
  }
  return groups
}

function loadPage({ label, file }) {
  if (!existsSync(at('content', file))) throw new Error(`SUMMARY.md lists ${file}, which does not exist`)
  let body = read('content', file)
  let description = ''
  const front = body.match(/^---\n([\s\S]*?)\n---\n/)
  if (front) {
    description = front[1].match(/^description:\s*(.+)$/m)?.[1].trim() ?? ''
    body = body.slice(front[0].length)
  }
  const h1 = body.match(/^#\s+(.+)$/m)
  if (!h1) throw new Error(`${file} needs a "# Title" line`)
  body = body.replace(h1[0], '')
  const slug = file === 'README.md' ? '' : file.replace(/\.md$/, '')
  return { label, file, slug, key: slug.replaceAll('/', '-') || 'welcome', title: h1[1].trim(), description, body }
}

// ── Markdown ────────────────────────────────────────────────────────────────

function render(page, pages, single, links) {
  const toc = []
  const sections = [{ id: '', title: '', text: '' }]
  const seen = new Map()
  const headingId = base => (single ? `${page.key}--${base}` : base)

  const href = raw => {
    if (/^(https?:|mailto:)/i.test(raw)) return { url: raw, external: true }
    if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(raw)) throw new Error(`${page.file}: link type not allowed: ${raw}`)
    const [path, anchor = ''] = raw.split('#')
    const target = path ? posix.normalize(posix.join(posix.dirname(page.file), path)) : page.file
    const to = pages.find(p => p.file === target)
    if (!to) throw new Error(`${page.file}: broken link to ${raw}`)
    links.push({ from: page.file, raw, key: to.key, anchor })
    if (single) return { url: `#${to.key}${anchor ? `--${anchor}` : ''}` }
    return { url: (path ? `/${to.slug}` : '') + (anchor ? `#${anchor}` : '') }
  }

  const md = new Marked({ gfm: true })
  md.use({
    tokenizer: {
      // After an inline <code>, <pre>, <kbd> or <script> tag, marked emits later text unescaped.
      // Clear that state so the default tokenizer (return false) escapes it.
      inlineText() {
        this.lexer.state.inRawBlock = false
        return false
      },
    },
    renderer: {
      // Pages come from pull requests, so raw HTML is shown as text and never run.
      html({ text }) {
        return /^\s*<!--[\s\S]*-->\s*$/.test(text) ? '' : esc(text)
      },
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens)
        const base = slugify(inner)
        const n = seen.get(base) ?? 0
        seen.set(base, n + 1)
        const id = n ? `${base}-${n}` : base
        if (depth <= 3) toc.push({ id: headingId(id), base: id, text: plain(inner), depth })
        sections.push({ id: headingId(id), base: id, title: plain(inner), text: '' })
        return `<h${depth} id="${esc(headingId(id))}"><a class="anchor" href="#${esc(headingId(id))}" aria-label="Link to this section">#</a>${inner}</h${depth}>\n`
      },
      link({ href: raw, tokens }) {
        const { url, external } = href(raw)
        return `<a href="${esc(url)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${this.parser.parseInline(tokens)}</a>`
      },
      image({ href: src, text }) {
        const target = posix.normalize(posix.join(posix.dirname(page.file), src))
        if (!/^images\/[\w.-]+$/.test(target)) throw new Error(`${page.file}: put images in content/images/ (got ${src})`)
        const name = src.split('/').pop()
        if (!existsSync(at('content', 'images', name))) throw new Error(`${page.file}: missing image ${src}`)
        const url = single ? dataUri(at('content', 'images', name)) : `/images/${name}`
        return `<img src="${url}" alt="${esc(text)}" loading="lazy">`
      },
      code({ text, lang }) {
        const name = (lang ?? '').trim().split(/\s+/)[0]
        const code = hljs.getLanguage(name) ? hljs.highlight(text, { language: name }).value : esc(text)
        return `<div class="code"><div class="code-bar"><span>${esc(name || 'text')}</span><button type="button" data-copy>Copy</button></div><pre tabindex="0"><code>${code}</code></pre></div>\n`
      },
      table(token) {
        const cell = (c, tag) => `<${tag}>${this.parser.parseInline(c.tokens)}</${tag}>`
        return `<div class="table"><table><thead><tr>${token.header.map(c => cell(c, 'th')).join('')}</tr></thead><tbody>${token.rows.map(r => `<tr>${r.map(c => cell(c, 'td')).join('')}</tr>`).join('')}</tbody></table></div>\n`
      },
    },
  })

  const html = md.parse(page.body)
  // Search text per section, taken from the rendered HTML.
  const parts = html.replace(/<div class="code-bar">.*?<\/div>/g, '').split(/<h[1-6] id="[^"]*">.*?<\/h[1-6]>/s)
  parts.forEach((part, i) => { if (sections[i]) sections[i].text = plain(part.replace(/<\/(p|li|td|th|div|b)>/g, ' ')).replace(/\s+/g, ' ').trim() })
  return { ...page, html, toc, sections }
}

// Fails the build if a page could put live markup on the site, for example after a marked upgrade.
function checkEscaping() {
  const body = [
    ...['code', 'pre', 'kbd', 'script'].flatMap(tag => [`a <${tag}> <meta http-equiv="refresh" `, `a <${tag}> <img/src=x onerror=alert(1)>`, `[a <${tag}> <meta x ](https://example.com)`]),
    '<div onclick="alert(1)">x</div>',
    'text <b onmouseover=alert(1)>bold</b> after',
    '<div><span><img src=x onerror=alert(1)',
    '[<img src=x onerror=alert(1)>](https://example.com)',
    '`<script>alert(1)</script>`',
    '```\n<svg onload=alert(1)>\n```',
    'a <code> <svg/onload=alert(1)> and <svg><script>alert(1)</script></svg>',
    '| <code> | <img/src=x onerror=alert(1) |\n| --- | --- |\n| a | b |',
  ].join('\n\n')
  const { html } = render({ file: 'escaping-check.md', key: 'check', body }, [], false, [])
  if (/<(meta|img|script|svg|div onclick|b onmouseover)\b/i.test(html)) throw new Error('raw HTML in a page is no longer escaped')
}

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' }
const dataUri = file => `data:${MIME[extname(file)]};base64,${readFileSync(file).toString('base64')}`

// ── Layout ──────────────────────────────────────────────────────────────────

const urlOf = (page, single) => (single ? `#${page.key}` : `/${page.slug}`)

function sidebar(groups, current, single) {
  return groups.map(g => `<div class="group">${g.title ? `<p>${esc(g.title)}</p>` : ''}<ul>${g.pages.map(p =>
    `<li><a href="${urlOf(p, single)}" data-key="${p.key}"${p.key === current ? ' aria-current="page"' : ''}>${esc(p.label)}</a></li>`).join('')}</ul></div>`).join('')
}

function article(page, i, pages, single) {
  const prev = pages[i - 1]
  const next = pages[i + 1]
  const step = (p, cls, word) => (p ? `<a class="${cls}" href="${urlOf(p, single)}"><small>${word}</small>${esc(p.label)}</a>` : '<span></span>')
  const toc = page.toc.length > 1
    ? `<aside class="toc" aria-label="On this page"><p>On this page</p>${page.toc.map(t => `<a class="d${t.depth}" href="#${esc(t.id)}">${esc(t.text)}</a>`).join('')}</aside>`
    : '<aside class="toc"></aside>'
  return `<div class="page" data-page="${page.key}"${single && i ? ' hidden' : ''}>
<main${single ? '' : ' id="ui_main"'}>
<h1>${esc(page.title)}</h1>
${page.description ? `<p class="lede">${esc(page.description)}</p>` : ''}
${page.html}
<p class="edit"><a href="${EDIT}${page.file}" target="_blank" rel="noopener noreferrer">${ICON.github}Edit this page on GitHub</a></p>
<nav class="steps" aria-label="Previous and next page">${step(prev, 'prev', 'Previous')}${step(next, 'next', 'Next')}</nav>
</main>
${toc}
</div>`
}

const FONTS = 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600;700&family=Manrope:wght@400;500;600;700;800&display=swap'

function shell({ groups, current, single, inner, logo }) {
  return `<header class="top">
<button type="button" class="icon menu" id="ui_menu" aria-label="Open navigation" aria-expanded="false" aria-controls="ui_side">${ICON.menu}</button>
<a class="brand" href="${single ? '#welcome' : '/'}"><img src="${logo}" alt="Markee" width="30" height="30">Docs</a>
<button type="button" class="find" id="ui_find">${ICON.search}<span>Search docs</span><kbd>Ctrl K</kbd></button>
<nav class="links" aria-label="Markee links"><a href="${REPO}" target="_blank" rel="noopener noreferrer" aria-label="Markee on GitHub">${ICON.github}</a><a class="cta" href="${APP}" target="_blank" rel="noopener noreferrer">Open Markee</a></nav>
</header>
<div class="layout">
<nav class="side" id="ui_side" aria-label="Documentation">${sidebar(groups, current, single)}</nav>
<div class="scrim" id="ui_scrim" hidden></div>
${inner}
</div>
<dialog id="ui_search" aria-label="Search docs">
<div class="q">${ICON.search}<input id="ui_q" type="text" placeholder="Search docs" autocomplete="off" spellcheck="false" aria-label="Search docs"><button type="button" id="ui_close">Esc</button></div>
<div id="ui_results" role="listbox" aria-label="Results"></div>
</dialog>`
}

// ── Build ───────────────────────────────────────────────────────────────────

export function build({ single = false } = {}) {
  checkEscaping()
  const groups = parseSummary()
  for (const g of groups) g.pages = g.pages.map(loadPage)
  const flat = groups.flatMap(g => g.pages)
  const listed = new Set(flat.map(p => p.file))
  for (const f of readdirSync(at('content'), { recursive: true }).map(f => f.replaceAll('\\', '/'))) {
    if (f.endsWith('.md') && f !== 'SUMMARY.md' && !listed.has(f)) throw new Error(`${f} is not listed in SUMMARY.md`)
  }

  const links = []
  const pages = flat.map(p => render(p, flat, single, links))
  for (const l of links) {
    if (l.anchor && !pages.find(p => p.key === l.key).sections.some(s => s.base === l.anchor)) throw new Error(`${l.from}: no heading matches ${l.raw}`)
  }
  const index = pages.flatMap(p => p.sections.filter(s => s.title || s.text).map(s => ({
    page: p.title, title: s.title, text: s.text, url: single ? `#${s.id || p.key}` : `/${p.slug}${s.id ? `#${s.id}` : ''}`,
  })))

  if (single) {
    const json = JSON.stringify(index).replaceAll('<', '\\u003c')
    writeFileSync(at('preview.html'), `<!DOCTYPE html>
<html lang="en" data-single><head><meta charset="utf-8">
<title>Markee docs</title>
<meta name="claude:search" content="Documentation site template for Markee in a GitBook-style layout: sidebar, search, page outline and edit links, on Markee's dark navy and pink theme. Readers browse guides on buying messages, raising funding, holding MARKEE, bidding, streaming and embedding. Also: developer docs, help center, knowledge base.">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="${FONTS}">
<style>${read('theme', 'style.css')}</style></head><body>
${shell({ groups, current: 'welcome', single, logo: dataUri(at('theme', 'logo.png')), inner: pages.map((p, i) => article(p, i, pages, true)).join('\n') })}
<script type="application/json" id="ui_index">${json}</script>
<script>${read('theme', 'app.js')}</script>
</body></html>`)
    return pages.length
  }

  const out = at('dist')
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  for (const f of ['style.css', 'app.js', 'logo.png']) cpSync(at('theme', f), join(out, f))
  if (existsSync(at('content', 'images'))) cpSync(at('content', 'images'), join(out, 'images'), { recursive: true })
  writeFileSync(join(out, 'search.json'), JSON.stringify(index))

  const doc = (page, inner) => {
    const title = page.slug ? `${page.title} | Markee docs` : 'Markee docs'
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="${esc(page.description)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(page.description)}">
${page.key ? `<link rel="canonical" href="${SITE}/${page.slug}">` : '<meta name="robots" content="noindex">'}
<link rel="icon" href="/logo.png">
<link rel="stylesheet" href="${FONTS.replaceAll('&', '&amp;')}"><link rel="stylesheet" href="/style.css">
<script src="/app.js" defer></script></head><body>
${shell({ groups, current: page.key, single, logo: '/logo.png', inner })}
</body></html>`
  }
  pages.forEach((page, i) => {
    const file = join(out, page.slug ? `${page.slug}.html` : 'index.html')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, doc(page, article(page, i, pages, false)))
  })
  writeFileSync(join(out, '404.html'), doc({ slug: '404', key: '', title: 'Page not found', description: '' },
    '<div class="page"><main id="ui_main"><h1>Page not found</h1><p class="lede">That page may have moved.</p><p><a href="/">Back to the docs home</a></p></main></div>'))
  return pages.length
}

function serve() {
  const run = () => { try { console.log(`Built ${build()} pages`) } catch (e) { console.error(e.message) } }
  run()
  let timer
  for (const dir of ['content', 'theme']) watch(at(dir), { recursive: true }, () => { clearTimeout(timer); timer = setTimeout(run, 100) })
  createServer((req, res) => {
    let path = '/_malformed'
    try { path = posix.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)) } catch { /* malformed */ }
    const base = path === '/' ? '/index.html' : path
    // Only serve files inside dist/. On Windows an encoded backslash would otherwise climb out.
    const inside = resolve(at('dist')) + sep
    const file = [base, `${base}.html`].map(p => resolve(at('dist', p))).find(p => p.startsWith(inside) && extname(p) && existsSync(p))
    res.writeHead(file ? 200 : 404, { 'Content-Type': MIME[extname(file ?? '.html')] ?? 'application/octet-stream' })
    res.end(readFileSync(file ?? at('dist', '404.html')))
  }).listen(4000, '127.0.0.1', () => console.log('http://localhost:4000'))
}

try {
  if (process.argv.includes('--serve')) serve()
  else {
    const single = process.argv.includes('--single')
    console.log(`Built ${build({ single })} pages into ${single ? 'preview.html' : 'dist/'}`)
  }
} catch (e) {
  console.error(`Docs build failed: ${e.message}`)
  process.exit(1)
}
