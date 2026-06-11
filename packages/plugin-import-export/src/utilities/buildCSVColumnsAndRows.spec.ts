import type { FlattenedField, PayloadRequest, SanitizedCollectionConfig } from 'payload'

import { describe, expect, it, vi } from 'vitest'

import { buildCSVColumnsAndRows } from './buildCSVColumnsAndRows.js'

const mockReq = {
  payload: {
    logger: {
      error: vi.fn(),
    },
  },
} as unknown as PayloadRequest

function createCollectionConfig(flattenedFields: FlattenedField[]): SanitizedCollectionConfig {
  return {
    flattenedFields,
  } as SanitizedCollectionConfig
}

describe('buildCSVColumnsAndRows', () => {
  it('should order group sub-fields according to user-selected fields order', () => {
    const flattenedFields: FlattenedField[] = [
      {
        name: 'meta',
        type: 'group',
        fields: [
          { name: 'title', type: 'text' },
          { name: 'description', type: 'textarea' },
          { name: 'slug', type: 'text' },
        ],
      } as unknown as FlattenedField,
    ]

    const collectionConfig = createCollectionConfig(flattenedFields)

    const docs = [{ meta: { description: 'A description', slug: 'my-slug', title: 'My Title' } }]

    const { columns } = buildCSVColumnsAndRows({
      collectionConfig,
      docs,
      exportFieldHooks: {},
      fields: ['meta.slug', 'meta.title'],
      req: mockReq,
    })

    const slugIdx = columns.indexOf('meta_slug')
    const titleIdx = columns.indexOf('meta_title')

    expect(slugIdx).toBeGreaterThanOrEqual(0)
    expect(titleIdx).toBeGreaterThanOrEqual(0)
    expect(slugIdx).toBeLessThan(titleIdx)
  })

  it('should expand localized fields when locale is all', () => {
    const flattenedFields: FlattenedField[] = [
      { localized: true, name: 'title', type: 'text' } as unknown as FlattenedField,
    ]

    const collectionConfig = createCollectionConfig(flattenedFields)

    const docs = [{ id: '1', title: { en: 'Hello', es: 'Hola' } }]

    const { columns, rows } = buildCSVColumnsAndRows({
      collectionConfig,
      docs,
      exportFieldHooks: {},
      locale: 'all',
      localeCodes: ['en', 'es'],
      req: mockReq,
    })

    expect(columns).toContain('title_en')
    expect(columns).toContain('title_es')
    expect(columns).not.toContain('title')

    expect(rows[0]!.title_en).toBe('Hello')
    expect(rows[0]!.title_es).toBe('Hola')
  })

  it('should handle group sub-fields with localized fields and preserve column order', () => {
    const flattenedFields: FlattenedField[] = [
      {
        name: 'meta',
        type: 'group',
        fields: [
          { localized: true, name: 'title', type: 'text' },
          { name: 'slug', type: 'text' },
        ],
      } as unknown as FlattenedField,
    ]

    const collectionConfig = createCollectionConfig(flattenedFields)

    const docs = [{ id: '1', meta: { slug: 'my-slug', title: { en: 'Hello', es: 'Hola' } } }]

    const { columns } = buildCSVColumnsAndRows({
      collectionConfig,
      docs,
      exportFieldHooks: {},
      locale: 'all',
      localeCodes: ['en', 'es'],
      req: mockReq,
    })

    expect(columns).toContain('meta_title_en')
    expect(columns).toContain('meta_title_es')
    expect(columns).toContain('meta_slug')

    // Schema order: title locales come before slug
    const titleEnIdx = columns.indexOf('meta_title_en')
    const titleEsIdx = columns.indexOf('meta_title_es')
    const slugIdx = columns.indexOf('meta_slug')

    expect(titleEnIdx).toBeLessThan(slugIdx)
    expect(titleEsIdx).toBeLessThan(slugIdx)
  })

  it('should filter disabled fields from both columns and data', () => {
    const flattenedFields: FlattenedField[] = [
      { name: 'title', type: 'text' } as FlattenedField,
      { name: 'secret', type: 'text' } as FlattenedField,
    ]

    const collectionConfig = createCollectionConfig(flattenedFields)

    const docs = [{ id: '1', secret: 'hidden', title: 'Hello' }]

    const { columns, rows } = buildCSVColumnsAndRows({
      collectionConfig,
      disabledFields: ['secret'],
      docs,
      exportFieldHooks: {},
      req: mockReq,
    })

    expect(columns).not.toContain('secret')
    expect(rows[0]).not.toHaveProperty('secret')
    expect(columns).toContain('title')
    expect(rows[0]!.title).toBe('Hello')
  })

  it('should pad missing columns with null', () => {
    const flattenedFields: FlattenedField[] = [
      { name: 'title', type: 'text' } as FlattenedField,
      { name: 'description', type: 'textarea' } as FlattenedField,
    ]

    const collectionConfig = createCollectionConfig(flattenedFields)

    const docs = [
      { id: '1', title: 'Hello' },
      { description: 'World', id: '2' },
    ]

    const { columns, rows } = buildCSVColumnsAndRows({
      collectionConfig,
      docs,
      exportFieldHooks: {},
      req: mockReq,
    })

    expect(columns).toContain('title')
    expect(columns).toContain('description')

    // First doc has title but missing description
    expect(rows[0]!.title).toBe('Hello')
    expect(rows[0]!.description).toBe(null)

    // Second doc has description but missing title
    expect(rows[1]!.description).toBe('World')
    expect(rows[1]!.title).toBe(null)
  })
})
