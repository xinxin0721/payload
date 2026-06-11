import type { CollectionConfig } from 'payload'

import path from 'path'
import { APIError } from 'payload'
import { fileURLToPath } from 'url'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

export const UploadHookErrorCollection: CollectionConfig = {
  slug: 'upload-hook-error',
  upload: {
    staticDir: path.resolve(dirname, '../../media/upload-hook-error'),
    imageSizes: [
      {
        name: 'thumbnail',
        height: 300,
        width: 400,
      },
    ],
  },
  admin: {
    useAsTitle: 'title',
  },
  fields: [
    {
      name: 'title',
      type: 'text',
    },
    {
      name: 'failOnUpdate',
      type: 'checkbox',
    },
  ],
  hooks: {
    beforeChange: [
      ({ data, operation }) => {
        if (operation === 'update' && data?.failOnUpdate) {
          throw new APIError('Simulated update hook error', 422, undefined, true)
        }
        return data
      },
    ],
  },
  versions: false,
}
