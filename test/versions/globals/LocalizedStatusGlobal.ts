import type { GlobalConfig } from 'payload'

import { localizedStatusGlobalSlug } from '../slugs.js'

const LocalizedStatusGlobal: GlobalConfig = {
  slug: localizedStatusGlobalSlug,
  fields: [
    {
      name: 'title',
      type: 'text',
      localized: true,
    },
  ],
  versions: {
    drafts: {
      localizeStatus: true,
    },
  },
}

export default LocalizedStatusGlobal
