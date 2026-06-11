import { describe, expect, it } from 'vitest'

import { filterToSelectedFields } from './getSchemaColumns.js'

describe('filterToSelectedFields', () => {
  describe('fields with their own column', () => {
    it('should include only the exact column for a date with timezones field', () => {
      const columns = ['id', 'title', 'dateWithTimezone', 'dateWithTimezone_tz', 'createdAt']

      const result = filterToSelectedFields(columns, ['title'])

      expect(result).toEqual(['title'])
    })

    it('should not include timezone companion when only date field is selected', () => {
      const columns = ['id', 'dateWithTimezone', 'dateWithTimezone_tz', 'createdAt']

      const result = filterToSelectedFields(columns, ['dateWithTimezone'])

      expect(result).toEqual(['dateWithTimezone'])
      expect(result).not.toContain('dateWithTimezone_tz')
    })

    it('should include both date and timezone companion when both are explicitly selected', () => {
      const columns = ['id', 'dateWithTimezone', 'dateWithTimezone_tz', 'createdAt']

      const result = filterToSelectedFields(columns, ['dateWithTimezone', 'dateWithTimezone_tz'])

      expect(result).toEqual(['dateWithTimezone', 'dateWithTimezone_tz'])
    })

    it('should preserve schema definition ordering regardless of user selection order', () => {
      const columns = ['id', 'title', 'email', 'createdAt']

      const result = filterToSelectedFields(columns, ['email', 'title', 'id'])

      expect(result).toEqual(['id', 'title', 'email'])
    })
  })

  describe('fields without their own column (groups, arrays, blocks)', () => {
    it('should expand a group to include its nested fields', () => {
      const columns = ['id', 'group_name', 'group_age', 'createdAt']

      const result = filterToSelectedFields(columns, ['group'])

      expect(result).toEqual(['group_name', 'group_age'])
    })

    it('should expand an array to include its nested fields', () => {
      const columns = ['id', 'items_0_title', 'items_0_value', 'createdAt']

      const result = filterToSelectedFields(columns, ['items'])

      expect(result).toEqual(['items_0_title', 'items_0_value'])
    })

    it('should expand blocks to include their nested fields', () => {
      const columns = ['id', 'blocks_0_hero_blockType', 'blocks_0_hero_title', 'createdAt']

      const result = filterToSelectedFields(columns, ['blocks'])

      expect(result).toEqual(['blocks_0_hero_blockType', 'blocks_0_hero_title'])
    })

    it('should expand a hasMany select to include indexed columns', () => {
      const columns = ['id', 'colors_0', 'createdAt']

      const result = filterToSelectedFields(columns, ['colors'])

      expect(result).toEqual(['colors_0'])
    })

    it('should expand a polymorphic relationship to include relationTo and id columns', () => {
      const columns = ['id', 'relField_relationTo', 'relField_id', 'createdAt']

      const result = filterToSelectedFields(columns, ['relField'])

      expect(result).toEqual(['relField_relationTo', 'relField_id'])
    })
  })

  describe('nested field selections with dot notation', () => {
    it('should resolve a specific nested field within a group', () => {
      const columns = ['id', 'group_name', 'group_age', 'createdAt']

      const result = filterToSelectedFields(columns, ['group.name'])

      expect(result).toEqual(['group_name'])
      expect(result).not.toContain('group_age')
    })
  })

  describe('mixed selections', () => {
    it('should handle groups and date fields together without sibling leakage', () => {
      const columns = [
        'id',
        'title',
        'group_name',
        'group_age',
        'dateWithTimezone',
        'dateWithTimezone_tz',
        'createdAt',
      ]

      const result = filterToSelectedFields(columns, ['id', 'group', 'dateWithTimezone'])

      expect(result).toEqual(['id', 'group_name', 'group_age', 'dateWithTimezone'])
      expect(result).not.toContain('dateWithTimezone_tz')
    })

    it('should not produce duplicates when a group and its nested field are both selected', () => {
      const columns = ['id', 'group_name', 'group_age']

      const result = filterToSelectedFields(columns, ['group', 'group.name'])

      const uniqueResult = [...new Set(result)]

      expect(result).toEqual(uniqueResult)
    })
  })

  describe('group sub-fields with localized fields', () => {
    it('should produce schema-ordered columns when selecting a group sub-field and a localized field', () => {
      // Schema order: id, title, localized (expanded to _en, _es, _de, _he), group.value, group.ignore, ...
      const columns = [
        'id',
        'title',
        'localized_en',
        'localized_es',
        'localized_de',
        'localized_he',
        'group_value',
        'group_ignore',
        'createdAt',
      ]

      // User selects localized first, then group.value — but output should follow schema order
      const result = filterToSelectedFields(columns, ['localized', 'group.value'])

      expect(result).toEqual([
        'localized_en',
        'localized_es',
        'localized_de',
        'localized_he',
        'group_value',
      ])
    })

    it('should produce schema-ordered columns regardless of user selection order', () => {
      const columns = [
        'id',
        'title',
        'localized_en',
        'localized_es',
        'group_value',
        'group_ignore',
        'createdAt',
      ]

      // Selecting group.value first, then localized — should still follow schema order
      const resultA = filterToSelectedFields(columns, ['group.value', 'localized'])
      const resultB = filterToSelectedFields(columns, ['localized', 'group.value'])

      // Both should produce the same schema-ordered result
      expect(resultA).toEqual(resultB)
      expect(resultA).toEqual(['localized_en', 'localized_es', 'group_value'])
    })

    it('should include all locale variants when a localized field is selected', () => {
      const columns = [
        'id',
        'title_en',
        'title_es',
        'title_de',
        'group_description_en',
        'group_description_es',
        'group_description_de',
        'createdAt',
      ]

      const result = filterToSelectedFields(columns, ['group.description', 'title'])

      expect(result).toEqual([
        'title_en',
        'title_es',
        'title_de',
        'group_description_en',
        'group_description_es',
        'group_description_de',
      ])
    })

    it('should exclude unselected group sub-fields', () => {
      const columns = [
        'id',
        'group_value',
        'group_ignore',
        'group_secret',
        'localized_en',
        'localized_es',
        'createdAt',
      ]

      const result = filterToSelectedFields(columns, ['group.value', 'localized'])

      // Schema order: group_value comes before localized in this schema
      expect(result).toEqual(['group_value', 'localized_en', 'localized_es'])
      expect(result).not.toContain('group_ignore')
      expect(result).not.toContain('group_secret')
    })

    it('should handle multiple group sub-fields with localized fields in schema order', () => {
      const columns = [
        'id',
        'localizedTitle_en',
        'localizedTitle_es',
        'meta_description',
        'meta_keywords',
        'meta_ogImage',
        'localizedContent_en',
        'localizedContent_es',
        'createdAt',
      ]

      const result = filterToSelectedFields(columns, [
        'meta.description',
        'localizedContent',
        'meta.keywords',
        'localizedTitle',
      ])

      // Schema order, not user-selection order
      expect(result).toEqual([
        'localizedTitle_en',
        'localizedTitle_es',
        'meta_description',
        'meta_keywords',
        'localizedContent_en',
        'localizedContent_es',
      ])
    })
  })
})
