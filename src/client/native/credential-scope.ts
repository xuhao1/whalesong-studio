// SPDX-License-Identifier: LGPL-3.0-or-later
import type { RpcParams } from '../../shared/rpc'

/** The pane chooses the scope: global omits root even while a book is open. */
export function credentialCheckParams(root?: string): RpcParams<'speech.status'> {
  return root === undefined ? { checkCredentials: true } : { root, checkCredentials: true }
}
