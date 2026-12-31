// Mobile navigation, search, copy buttons and the "On this page" highlight. The pages read fine without it.
{
  const $ = id => document.getElementById(id)
  const single = 'single' in document.documentElement.dataset

  // Navigation drawer
  const setMenu = open => {
    $('ui_side').classList.toggle('open', open)
    $('ui_scrim').hidden = !open
    $('ui_menu').setAttribute('aria-expanded', String(open))
  }
  $('ui_menu').addEventListener('click', () => setMenu(!$('ui_side').classList.contains('open')))
  $('ui_scrim').addEventListener('click', () => setMenu(false))
  $('ui_side').addEventListener('click', e => { if (e.target.closest('a')) setMenu(false) })

  // Outline highlight
  let headings = []
  const spy = () => {
    let on = headings[0]
    for (const h of headings) if (h.getBoundingClientRect().top < 140) on = h
    document.querySelectorAll('.toc a').forEach(a => a.classList.toggle('on', !!on && a.getAttribute('href') === '#' + on.id))
  }
  const collect = () => {
    headings = [...document.querySelectorAll('.page:not([hidden]) :is(h2,h3)[id]')]
    spy()
  }
  addEventListener('scroll', spy, { passive: true })

  // The one-file preview holds every page and shows the one named in the hash.
  const route = () => {
    const hash = decodeURIComponent(location.hash.slice(1))
    const pages = [...document.querySelectorAll('.page')]
    const page = pages.find(p => p.dataset.page === hash.split('--')[0]) || pages[0]
    pages.forEach(p => { p.hidden = p !== page })
    document.querySelectorAll('.side a').forEach(a => {
      if (a.dataset.key === page.dataset.page) a.setAttribute('aria-current', 'page')
      else a.removeAttribute('aria-current')
    })
    const heading = hash.includes('--') && $(hash)
    if (heading) heading.scrollIntoView()
    else scrollTo(0, 0)
    collect()
  }
  if (single) { addEventListener('hashchange', route); route() } else collect()

  // Copy buttons
  document.addEventListener('click', async e => {
    const button = e.target.closest('[data-copy]')
    if (!button) return
    try {
      await navigator.clipboard.writeText(button.closest('.code').querySelector('code').textContent)
      button.textContent = 'Copied'
    } catch { button.textContent = 'Select and copy' }
    setTimeout(() => { button.textContent = 'Copy' }, 1600)
  })

  // Search
  let index = null
  let active = 0
  const load = async () => {
    if (index) return
    index = single ? JSON.parse($('ui_index').textContent) : await (await fetch('/search.json')).json()
  }
  const mac = /Mac|iP(hone|ad)/.test(navigator.platform)
  if (mac) $('ui_find').querySelector('kbd').textContent = '⌘ K'

  const note = text => {
    const p = document.createElement('p')
    p.textContent = text
    $('ui_results').replaceChildren(p)
  }
  const mark = i => {
    const items = [...$('ui_results').querySelectorAll('a')]
    if (!items.length) return
    active = (i + items.length) % items.length
    items.forEach((a, n) => a.setAttribute('aria-selected', String(n === active)))
    items[active].scrollIntoView({ block: 'nearest' })
  }
  const search = () => {
    if (!index) return
    const words = $('ui_q').value.toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return note('Type to search every page.')
    const hits = index.map(s => {
      const title = `${s.page} ${s.title}`.toLowerCase()
      const text = s.text.toLowerCase()
      if (!words.every(w => title.includes(w) || text.includes(w))) return null
      return { s, score: words.reduce((n, w) => n + (title.includes(w) ? 5 : 1), 0) }
    }).filter(Boolean).sort((a, b) => b.score - a.score).slice(0, 12)
    if (!hits.length) return note('Nothing matches. Try a shorter word.')
    $('ui_results').replaceChildren(...hits.map(({ s }) => {
      const a = document.createElement('a')
      const b = document.createElement('b')
      a.href = encodeURI(s.url)
      a.setAttribute('role', 'option')
      b.textContent = s.title ? `${s.page}: ${s.title}` : s.page
      const found = s.text.toLowerCase().indexOf(words[0])
      const from = Math.max(0, found - 40)
      a.append(b, (from ? '…' : '') + s.text.slice(from, from + 130) + (s.text.length > from + 130 ? '…' : ''))
      return a
    }))
    mark(0)
  }
  const open = async () => {
    if ($('ui_search').open) return
    $('ui_search').showModal()
    $('ui_q').select()
    if (!index) note('Loading…')
    try { await load(); search() } catch { note('Search could not load. Check your connection and reopen it.') }
  }
  $('ui_find').addEventListener('click', open)
  $('ui_close').addEventListener('click', () => $('ui_search').close())
  $('ui_q').addEventListener('input', search)
  $('ui_search').addEventListener('click', e => { if (e.target === $('ui_search') || e.target.closest('#ui_results a')) $('ui_search').close() })
  $('ui_q').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); mark(active + 1) }
    if (e.key === 'ArrowUp') { e.preventDefault(); mark(active - 1) }
    if (e.key === 'Enter') { e.preventDefault(); $('ui_results').querySelectorAll('a')[active]?.click() }
  })
  addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open() }
    if (e.key === 'Escape') setMenu(false)
  })
}
