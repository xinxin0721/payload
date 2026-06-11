import type { Access } from '../config/types.js'
import type { PayloadRequest, Where } from '../types/index.js'

import { executeAccess } from '../auth/executeAccess.js'
import { hasWhereAccessResult } from '../auth/types.js'
import { combineQueries } from '../database/combineQueries.js'

type ResolveTrashAccessArgs = {
  deleteAccess: Access
  enableTrash: boolean
  fullWhere: Where
  overrideAccess?: boolean
  req: PayloadRequest
  trash: boolean
}

type ResolveTrashAccessResult = {
  fullWhere: Where
  trash: boolean
}

/**
 * When `trash=true`, check the caller's delete access before allowing
 * trashed documents to be visible.  If the caller lacks delete permission,
 * `trash` is downgraded to `false` so `appendNonTrashedFilter` will
 * exclude trashed documents automatically.
 */
export const resolveTrashAccess = async ({
  deleteAccess,
  enableTrash,
  fullWhere,
  overrideAccess,
  req,
  trash,
}: ResolveTrashAccessArgs): Promise<ResolveTrashAccessResult> => {
  if (!trash || !enableTrash || overrideAccess) {
    return { fullWhere, trash }
  }

  const deleteAccessResult = await executeAccess({ disableErrors: true, req }, deleteAccess)

  if (deleteAccessResult === false) {
    return { fullWhere, trash: false }
  }

  if (hasWhereAccessResult(deleteAccessResult)) {
    return {
      fullWhere: combineQueries(fullWhere, deleteAccessResult),
      trash: true,
    }
  }

  return { fullWhere, trash: true }
}
