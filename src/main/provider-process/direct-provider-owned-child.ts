import { directOwnerUnreaped } from './provider-child'
import { DirectProviderChild } from './direct-provider-child'
import { proveProviderOwnedWorkloadGone } from './provider-owned-workload-proof'

/** Direct provider whose later close can re-prove an exited workload instead of trusting a stale verdict. */
export class OwnedDirectProviderChild extends DirectProviderChild {
  async proveOwnedWorkloadGone(): Promise<boolean> {
    await this.faultOwnership.refreshOwnedDescendants(
      this.ownership?.identity.watcher,
      directOwnerUnreaped(this.raw) === true
    )
    const proven = await proveProviderOwnedWorkloadGone({
      identity: this.ownership?.identity,
      descendants: await this.faultOwnership.ownedDescendantCensus()
    })
    if (!proven) {
      return false
    }
    this.groupVerdict = 'exited'
    await this.ownership?.remove().catch(() => {})
    return true
  }
}
