import { describe, expect, it } from 'vitest'

import { parse } from 'qs-esm'

import { buildSearchParams } from './buildSearchParams.js'

/** Parse the query string returned by buildSearchParams into an object */
const parseQS = (qs: string) => parse(qs.startsWith('?') ? qs.slice(1) : qs)

describe('buildSearchParams', () => {
  it('should return empty string when no args provided', () => {
    expect(buildSearchParams({})).toBe('')
  })

  // ── Boolean params that must preserve `false` ────────────────────────

  describe('boolean params with false values', () => {
    it('should include draft=false', () => {
      const result = parseQS(buildSearchParams({ draft: false }))
      expect(result).toHaveProperty('draft', 'false')
    })

    it('should include draft=true', () => {
      const result = parseQS(buildSearchParams({ draft: true }))
      expect(result).toHaveProperty('draft', 'true')
    })

    it('should include trash=false', () => {
      const result = parseQS(buildSearchParams({ trash: false }))
      expect(result).toHaveProperty('trash', 'false')
    })

    it('should include pagination=false', () => {
      const result = parseQS(buildSearchParams({ pagination: false }))
      expect(result).toHaveProperty('pagination', 'false')
    })

    it('should include fallback-locale=false when fallbackLocale is false', () => {
      const result = parseQS(buildSearchParams({ fallbackLocale: false }))
      expect(result).toHaveProperty('fallback-locale', 'false')
    })

    it('should include fallback-locale string when fallbackLocale is a locale string', () => {
      const result = parseQS(buildSearchParams({ fallbackLocale: 'de' }))
      expect(result).toHaveProperty('fallback-locale', 'de')
    })

    it('should include joins=false when joins is false', () => {
      const result = parseQS(buildSearchParams({ joins: false }))
      expect(result).toHaveProperty('joins', 'false')
    })

    it('should include joins object when joins is a record', () => {
      const result = parseQS(buildSearchParams({ joins: { comments: { limit: 10 } } }))
      expect(result).toHaveProperty('joins.comments.limit', '10')
    })
  })

  // ── Omitting undefined boolean params ────────────────────────────────

  describe('undefined boolean params are omitted', () => {
    it('should omit draft when undefined', () => {
      const result = buildSearchParams({ locale: 'en' })
      expect(result).not.toContain('draft')
    })

    it('should omit trash when undefined', () => {
      const result = buildSearchParams({ locale: 'en' })
      expect(result).not.toContain('trash')
    })

    it('should omit pagination when undefined', () => {
      const result = buildSearchParams({ locale: 'en' })
      expect(result).not.toContain('pagination')
    })

    it('should omit fallback-locale when undefined', () => {
      const result = buildSearchParams({ locale: 'en' })
      expect(result).not.toContain('fallback-locale')
    })

    it('should omit joins when undefined', () => {
      const result = buildSearchParams({ locale: 'en' })
      expect(result).not.toContain('joins')
    })
  })

  // ── Numeric params ───────────────────────────────────────────────────

  describe('numeric params', () => {
    it('should include depth=0', () => {
      const result = parseQS(buildSearchParams({ depth: 0 }))
      expect(result).toHaveProperty('depth', '0')
    })

    it('should include page and limit', () => {
      const result = parseQS(buildSearchParams({ page: 2, limit: 10 }))
      expect(result).toHaveProperty('page', '2')
      expect(result).toHaveProperty('limit', '10')
    })
  })

  // ── where / select / sort keep existing behavior ─────────────────────

  describe('complex params (existing behavior)', () => {
    it('should serialize where as nested object', () => {
      const result = parseQS(
        buildSearchParams({ where: { title: { equals: 'hello' } } }),
      )
      expect(result).toHaveProperty('where.title.equals', 'hello')
    })

    it('should serialize select as nested object', () => {
      const result = parseQS(
        buildSearchParams({ select: { title: true, content: true } }),
      )
      expect(result).toHaveProperty('select.title', 'true')
      expect(result).toHaveProperty('select.content', 'true')
    })

    it('should serialize sort as comma-separated string', () => {
      const result = parseQS(buildSearchParams({ sort: ['-createdAt', 'title'] }))
      expect(result).toHaveProperty('sort', '-createdAt,title')
    })

    it('should serialize sort string directly', () => {
      const result = parseQS(buildSearchParams({ sort: '-createdAt' }))
      expect(result).toHaveProperty('sort', '-createdAt')
    })
  })

  // ── Multiple params combined ─────────────────────────────────────────

  it('should combine multiple params including false values', () => {
    const result = parseQS(
      buildSearchParams({
        draft: false,
        fallbackLocale: false,
        joins: false,
        depth: 0,
        locale: 'en',
      }),
    )
    expect(result).toHaveProperty('draft', 'false')
    expect(result).toHaveProperty('fallback-locale', 'false')
    expect(result).toHaveProperty('joins', 'false')
    expect(result).toHaveProperty('depth', '0')
    expect(result).toHaveProperty('locale', 'en')
  })
})
