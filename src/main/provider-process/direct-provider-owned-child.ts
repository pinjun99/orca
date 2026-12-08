import { DirectProviderChild } from './direct-provider-child'
import { proveProviderOwnedWorkloadGone } from './provider-owned-workload-proof'

/** Direct provider whose later close can re-prove an exited workload instead of trusting a stale verdict. */
export class OwnedDirectProviderChild extends DirectProviderChild {
  async proveOwnedWorkloadGone(): Promise<boolean> {
    const proven = await proveProviderOwnedWorkloadGone({
      identity: this.ownership?.identity,
      descendantsCleaned: await this.faultOwnership.descendantsCleaned()
    })
    if (!proven) {
      return false
    }
    this.groupVerdict = 'exited'
    await this.ownership?.remove().catch(() => {})
    return true
  }
}
