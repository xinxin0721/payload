import type { CollectionConfig } from 'payload'

import { localizedStatusCollectionSlug } from '../slugs.js'

const LocalizedStatusPosts: CollectionConfig = {
  slug: localizedStatusCollectionSlug,
  versions: {
    drafts: {
      localizeStatus: true,
    },
  },
  fields: [
    {
      name: 'text',
      type: 'text',
      localized: true,
    },
    {
      name: 'description',
      type: 'text',
      localized: true,
    },
  ],
}

export default LocalizedStatusPosts
