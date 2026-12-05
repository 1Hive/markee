'use client'

import { useEffect, useMemo, useState } from 'react'
import { normalizeHost } from '@/lib/views/host'
import type { SdkVersionObservation } from '@/lib/sdk/client-observations'
import type { BoardViewBreakdown } from '@/lib/views/boards'

type Board = { address: string; name?: string; migratedFrom?: string | null; siteUrl?: string | null; topMarkeeAddress?: string | null; category: string }
type Verification = { verifiedUrls: string[]; linkedFiles: Array<{ repoFullName: string; filePath: string; verified: boolean }> }
type Evidence = { verification: Record<string, Verification>; sdk: Record<string, Record<string, SdkVersionObservation>>; apiObserved: Record<string, Record<string, { lastSeen: number }>>; views: Record<string, BoardViewBreakdown> }
type Column = 'board' | 'category' | 'contract' | 'integration' | 'sdk' | 'totalViews' | 'currentMessageViews'
type Sort = { column: Column; direction: 'ascending' | 'descending' }

const columns = [
  ['board', 'Board'], ['category', 'Category'], ['contract', 'Contract'],
  ['integration', 'Verified integrations'], ['sdk', 'SDK version'],
  ['totalViews', 'Total views'], ['currentMessageViews', 'Current message views'],
] as const
const initialFilters = { category: 'all', contract: 'all', integration: 'all', sdk: 'all' }
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
const formatViews = new Intl.NumberFormat('en-US')

function compareVersions(left: string, right: string) {
  const [leftRelease, ...leftTags] = left.split('-')
  const [rightRelease, ...rightTags] = right.split('-')
  return collator.compare(leftRelease, rightRelease)
    || Number(leftTags.length === 0) - Number(rightTags.length === 0)
    || collator.compare(leftTags.join('-'), rightTags.join('-'))
}

const categories = ['openinternet', 'forsale', 'streaming'] as const
const categoryName: Record<string, string> = { openinternet: 'Open Internet', forsale: 'For Sale', streaming: 'For Rent' }
const colors = { bg: '#0a0e2e', panel: '#10163c', border: '#2d345e', text: '#f4f3ff', muted: '#a7abc8', pink: '#f897fe', green: '#76d9ad' }

async function loadBoards(): Promise<Board[]> {
  const lists = await Promise.all(categories.map(async category => {
    const response = await fetch(`/api/${category}/leaderboards`, { cache: 'no-store' })
    if (!response.ok) throw new Error(`${category} boards: HTTP ${response.status}`)
    const data = await response.json()
    if (!Array.isArray(data?.leaderboards)) throw new Error(`${category} boards unavailable`)
    return data.leaderboards.map((board: Board) => ({ ...board, category }))
  }))
  return [...new Map(lists.flat().map(board => [board.address.toLowerCase(), board])).values()]
}

async function loadEvidence(boards: Board[]): Promise<Evidence> {
  const result: Evidence = { verification: {}, sdk: {}, apiObserved: {}, views: {} }
  for (let i = 0; i < boards.length; i += 200) {
    const batch = boards.slice(i, i + 200)
    const response = await fetch('/api/boards/client-observations', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
      body: JSON.stringify({
        addresses: batch.map(board => board.address),
        topMarkeeAddresses: batch.map(board => board.topMarkeeAddress ?? null),
      }),
    })
    if (!response.ok) throw new Error(`Integration evidence: HTTP ${response.status}`)
    const data = await response.json() as Evidence
    Object.assign(result.verification, data.verification)
    Object.assign(result.sdk, data.sdk)
    Object.assign(result.apiObserved, data.apiObserved)
    Object.assign(result.views, data.views)
  }
  return result
}

function describeBoard(board: Board, evidence: Evidence) {
  const address = board.address.toLowerCase()
  const verification = evidence.verification[address]
  const sites = verification?.verifiedUrls ?? []
  const files = verification?.linkedFiles?.filter(file => file.verified) ?? []
  const sdk = evidence.sdk[address] ?? {}
  const api = evidence.apiObserved[address] ?? {}
  const versions = Object.values(sdk).map(signal => signal.version).sort(compareVersions)
  const hosts = sites.map(url => normalizeHost(url) ?? url)
  const repositories = files.map(file => `${file.repoFullName}/${file.filePath}`)
  const views = evidence.views[address]
  const sortValues: Record<Column, string | number | undefined> = {
    board: board.name || board.address,
    category: categoryName[board.category],
    contract: board.migratedFrom ? 'Migrated successor' : 'No predecessor listed',
    integration: hosts[0] ?? (repositories[0] ? `GitHub: ${repositories[0]}` : undefined),
    sdk: versions.at(-1),
    totalViews: views?.total,
    currentMessageViews: views?.currentMessage ?? undefined,
  }

  return {
    board, sites, files, sdk, api, versions, views, sortValues,
    apiOnly: Object.keys(api).some(host => !sdk[host]),
    searchText: [board.name, board.address, board.siteUrl, ...sites, ...repositories, ...versions].join(' ').toLowerCase(),
  }
}

function compareRows(left: ReturnType<typeof describeBoard>, right: ReturnType<typeof describeBoard>, sort: Sort) {
  const a = left.sortValues[sort.column]
  const b = right.sortValues[sort.column]
  const compare = sort.column === 'sdk' ? compareVersions : collator.compare
  if (a === undefined || b === undefined) return Number(a === undefined) - Number(b === undefined)
  const order = typeof a === 'number' && typeof b === 'number' ? a - b : compare(String(a), String(b))
  return (sort.direction === 'ascending' ? 1 : -1) * order
}

function matchesFilters(row: ReturnType<typeof describeBoard>, filters: typeof initialFilters, term: string) {
  const { board, sites, files, api, versions, apiOnly, searchText } = row
  if (term && !searchText.includes(term)) return false
  if (filters.category !== 'all' && board.category !== filters.category) return false
  if (filters.contract !== 'all' && Boolean(board.migratedFrom) !== (filters.contract === 'migrated')) return false
  if (filters.integration === 'website' && !sites.length) return false
  if (filters.integration === 'github' && !files.length) return false
  if (filters.integration === 'both' && (!sites.length || !files.length)) return false
  if (filters.integration === 'none' && (sites.length || files.length)) return false

  switch (filters.sdk) {
    case 'all': return true
    case 'reported': return versions.length > 0
    case 'api': return apiOnly
    case 'unknown': return (sites.length > 0 || files.length > 0) && versions.length === 0 && Object.keys(api).length === 0
    default: return versions.includes(filters.sdk)
  }
}

export function IntegrationAudit() {
  const [boards, setBoards] = useState<Board[]>([])
  const [evidence, setEvidence] = useState<Evidence>({ verification: {}, sdk: {}, apiObserved: {}, views: {} })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filters, setFilters] = useState(initialFilters)
  const [sort, setSort] = useState<Sort>()
  const [query, setQuery] = useState('')

  useEffect(() => {
    let current = true
    loadBoards()
      .then(async list => ({ list, details: await loadEvidence(list) }))
      .then(({ list, details }) => { if (current) { setBoards(list); setEvidence(details); setLoading(false) } })
      .catch(reason => { if (current) { setError(reason instanceof Error ? reason.message : 'Unable to load integration audit'); setLoading(false) } })
    return () => { current = false }
  }, [])

  const allRows = useMemo(() => boards.map(board => describeBoard(board, evidence)), [boards, evidence])
  const sdkVersions = useMemo(() => [...new Set(allRows.flatMap(row => row.versions))].sort(compareVersions).reverse(), [allRows])
  const rows = useMemo(() => {
    const term = query.trim().toLowerCase()
    const filtered = allRows.filter(row => matchesFilters(row, filters, term))
    return sort ? filtered.sort((left, right) => compareRows(left, right, sort)) : filtered
  }, [allRows, filters, query, sort])

  const hasFilters = Boolean(query) || Object.values(filters).some(value => value !== 'all')
  function toggleSort(column: Column) {
    setSort(current => ({
      column,
      direction: current?.column === column && current.direction === 'ascending' ? 'descending' : 'ascending',
    }))
  }
  const inputStyle = { background: colors.bg, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 8, padding: '10px 12px' }
  const filterControls = [
    { key: 'category', label: 'Category', options: [['all', 'All categories'], ...categories.map(category => [category, categoryName[category]])] },
    { key: 'contract', label: 'Migration status', options: [['all', 'Any migration status'], ['migrated', 'Migrated successor'], ['unlisted', 'No predecessor listed']] },
    { key: 'integration', label: 'Verified integrations', options: [['all', 'Any integration'], ['website', 'Verified website'], ['github', 'Verified GitHub'], ['both', 'Website and GitHub'], ['none', 'None verified']] },
    { key: 'sdk', label: 'SDK evidence or version', options: [['all', 'Any SDK evidence'], ['reported', 'Version reported'], ['api', 'API observed, version unknown'], ['unknown', 'Verified, no API signal'], ...sdkVersions.map(version => [version, `SDK ${version}`])] },
  ] as const

  return <main style={{ minHeight: '100vh', background: colors.bg, color: colors.text, padding: '32px clamp(16px, 4vw, 64px)', fontFamily: 'Inter, system-ui, sans-serif' }}>
    <div style={{ maxWidth: 1300, margin: '0 auto' }}>
      <p style={{ color: colors.pink, fontSize: 12, letterSpacing: 2, textTransform: 'uppercase' }}>Markee operations</p>
      <h1 style={{ margin: '6px 0 10px', fontSize: 'clamp(26px, 3vw, 36px)' }}>Integration audit</h1>
      {loading ? <p>Loading boards and integration evidence…</p> : error ? <p role="alert" style={{ color: '#ff9c9c' }}>{error}</p> : <>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', margin: '24px 0 16px' }}>
          <input aria-label="Search boards" placeholder="Search board, address, site, or repo" value={query} onChange={event => setQuery(event.target.value)} style={{ ...inputStyle, minWidth: 0, flex: '1 1 260px' }} />
          {filterControls.map(({ key, label, options }) => (
            <select key={key} aria-label={label} value={filters[key]} onChange={event => {
              const value = event.target.value
              setFilters(current => ({ ...current, [key]: value }))
            }} style={{ ...inputStyle, maxWidth: '100%' }}>
              {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          ))}
          {hasFilters && <button type="button" style={{ ...inputStyle, cursor: 'pointer' }} onClick={() => { setQuery(''); setFilters(initialFilters) }}>Clear filters</button>}
        </div>
        <div style={{ overflowX: 'auto', border: `1px solid ${colors.border}`, borderRadius: 12 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 1000, textAlign: 'left' }}>
            <thead style={{ background: colors.panel }}><tr>{columns.map(([column, label]) => {
              const direction = sort?.column === column ? sort.direction : undefined
              return <th key={column} scope="col" aria-sort={direction} style={{ padding: 0 }}>
                <button type="button" onClick={() => toggleSort(column)} style={{
                  border: 0, background: 'transparent', padding: '12px 14px', display: 'flex', alignItems: 'center',
                  gap: 6, width: '100%', cursor: 'pointer', color: direction ? colors.text : colors.muted,
                  font: 'inherit', fontSize: 12, fontWeight: 700, textAlign: 'left',
                }}>
                  {label}<span aria-hidden="true" style={{ opacity: direction ? 1 : 0.55 }}>{direction === 'ascending' ? '↑' : direction === 'descending' ? '↓' : '↕'}</span>
                </button>
              </th>
            })}</tr></thead>
            <tbody>
            {rows.length === 0 && <tr><td colSpan={columns.length} style={{ padding: '24px 14px', color: colors.muted }}>No boards match these filters.</td></tr>}
            {rows.map(({ board, sites, files, sdk, api, views, sortValues }) => {
              return <tr key={board.address} style={{ borderTop: `1px solid ${colors.border}`, verticalAlign: 'top' }}>
                <td style={{ padding: '14px' }}><a href={`/markee/${board.address}`} style={{ color: colors.text, fontWeight: 650 }}>{board.name || `${board.address.slice(0, 8)}…`}</a><div style={{ color: colors.muted, fontFamily: 'monospace', fontSize: 11 }}>{board.address}</div></td>
                <td style={{ padding: '14px', whiteSpace: 'nowrap' }}>{sortValues.category}</td>
                <td style={{ padding: '14px', whiteSpace: 'nowrap', color: colors.muted }}>{sortValues.contract}</td>
                <td style={{ padding: '14px' }}>{sites.length === 0 && files.length === 0 ? <span style={{ color: colors.muted }}>None verified</span> : <>{sites.map(url => <div key={url}><a href={url} target="_blank" rel="noopener noreferrer" style={{ color: colors.pink }}>{normalizeHost(url) ?? url}</a></div>)}{files.map(file => <div key={`${file.repoFullName}/${file.filePath}`} style={{ color: colors.muted }}>GitHub: {file.repoFullName}/{file.filePath}</div>)}</>}</td>
                <td style={{ padding: '14px' }}>{sites.length === 0 ? <span style={{ color: colors.muted }}>No website to classify</span> : sites.map(url => {
                  const host = normalizeHost(url) ?? ''
                  const signal = sdk[host]
                  const apiCall = api[host]
                  const title = signal ? `Self-reported SDK version; last seen ${new Date(signal.lastSeen).toLocaleString()}` : apiCall ? `Unmarked SDK API snapshot last seen ${new Date(apiCall.lastSeen).toLocaleString()}. This does not identify the npm package.` : 'No observed SDK API call from this verified host. Older SDK or custom client usage remains unknown.'
                  return <div key={url} title={title} style={{ color: signal ? colors.green : apiCall ? colors.pink : colors.muted, whiteSpace: 'nowrap' }}>{signal ? `Markee SDK ${signal.version}` : apiCall ? 'SDK API observed; client unknown' : 'Unknown'}</div>
                })}</td>
                <td style={{ padding: '14px', fontVariantNumeric: 'tabular-nums' }} title={views
                  ? 'All-time views for the board and every message that has held #1'
                  : 'View counts unavailable'}>{views ? formatViews.format(views.total) : '—'}</td>
                <td style={{ padding: '14px', fontVariantNumeric: 'tabular-nums' }} title={views
                  ? views.currentMessage === null ? 'No current message' : 'All-time views for the current #1 message'
                  : 'View counts unavailable'}>{views && views.currentMessage !== null ? formatViews.format(views.currentMessage) : '—'}</td>
              </tr>
            })}</tbody>
          </table>
        </div>
        <p style={{ color: colors.muted, fontSize: 12 }}>{rows.length} of {boards.length} boards shown. This page is unlisted and excluded from search indexing; the link itself is not access control.</p>
      </>}
    </div>
  </main>
}
