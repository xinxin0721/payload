import { describe, expect, it } from 'vitest'

import { buildSearchParams } from './buildSearchParams.js'

describe('buildSearchParams', () => {
  it('should return empty string when no args provided', () => {
    expect(buildSearchParams({})).toBe('')
  })

  describe('boolean params that accept false', () => {
    it('should include draft=false', () => {
      const result = buildSearchParams({ draft: false })

      expect(result).toContain('draft=false')
    })

    it('should include draft=true', () => {
      const result = buildSearchParams({ draft: true })

      expect(result).toContain('draft=true')
    })

    it('should include trash=false', () => {
      const result = buildSearchParams({ trash: false })

      expect(result).toContain('trash=false')
    })

    it('should include trash=true', () => {
      const result = buildSearchParams({ trash: true })

      expect(result).toContain('trash=true')
    })

    it('should include pagination=false', () => {
      const result = buildSearchParams({ pagination: false })

      expect(result).toContain('pagination=false')
    })

    it('should include pagination=true', () => {
      const result = buildSearchParams({ pagination: true })

      expect(result).toContain('pagination=true')
    })

    it('should include fallback-locale=false when fallbackLocale is false', () => {
      const result = buildSearchParams({ fallbackLocale: false })

      expect(result).toContain('fallback-locale=false')
    })

    it('should include fallback-locale with locale string value', () => {
      const result = buildSearchParams({ fallbackLocale: 'en' })

      expect(result).toContain('fallback-locale=en')
    })

    it('should not include fallback-locale when undefined', () => {
      const result = buildSearchParams({})

      expect(result).not.toContain('fallback-locale')
    })

    it('should include joins=false', () => {
      const result = buildSearchParams({ joins: false })

      expect(result).toContain('joins=false')
    })

    it('should include joins object when provided', () => {
      const result = buildSearchParams({ joins: { posts: { limit: 10 } } })

      expect(result).toContain('joins')
    })

    it('should not include joins when undefined', () => {
      const result = buildSearchParams({})

      expect(result).not.toContain('joins')
    })
  })

  describe('omits params when not provided', () => {
    it('should not include draft when undefined', () => {
      const result = buildSearchParams({ limit: 10 })

      expect(result).not.toContain('draft')
    })

    it('should not include trash when undefined', () => {
      const result = buildSearchParams({ limit: 10 })

      expect(result).not.toContain('trash')
    })

    it('should not include pagination when undefined', () => {
      const result = buildSearchParams({ limit: 10 })

      expect(result).not.toContain('pagination')
    })
  })

  describe('numeric params', () => {
    it('should include depth', () => {
      const result = buildSearchParams({ depth: 2 })

      expect(result).toContain('depth=2')
    })

    it('should include page', () => {
      const result = buildSearchParams({ page: 3 })

      expect(result).toContain('page=3')
    })

    it('should include limit', () => {
      const result = buildSearchParams({ limit: 25 })

      expect(result).toContain('limit=25')
    })
  })

  describe('combined params', () => {
    it('should serialize multiple false values together', () => {
      const result = buildSearchParams({
        draft: false,
        fallbackLocale: false,
        joins: false,
        pagination: false,
        trash: false,
      })

      expect(result).toContain('draft=false')
      expect(result).toContain('trash=false')
      expect(result).toContain('pagination=false')
      expect(result).toContain('fallback-locale=false')
      expect(result).toContain('joins=false')
    })
  })
})
