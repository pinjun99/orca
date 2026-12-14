import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import type { WorkspaceHookOwner } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { SetupDecision } from '../../../../shared/worktree/create-types'
import { approvedOrcaHookContentHashes } from '../../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import { resolveHookCommandSourcePolicy } from '../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import type { PersistedTrustedOrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { parseOrcaYaml } from '../../../../shared/workspace-setup/orca-yaml'
import { hashOrcaHookTrustContent } from '../../../workspace-hooks/created-worktree-setup-trust'

export type CompanionSetupStep = {
  memberId: string
  displayName: string
  sourcePath: string
  checkoutPath: string
  script: string
}

export type SkippedCompanionSetup = {
  displayName: string
  reason: 'not-approved' | 'unreadable'
}

export type ResolveCompanionSetupResult = {
  steps: CompanionSetupStep[]
  skipped: SkippedCompanionSetup[]
}

/** Setup-script hashes the user approved, keyed by the repository that recorded them. */
export type CompanionMemberSetupApprovals = {
  approvedSetupHashesByRepoId?: Readonly<Record<string, readonly string[]>>
}

const MAX_NAMED_SKIPPED_REPOS = 5

type CompanionScriptRead =
  | { status: 'script'; script: string }
  | { status: 'none' }
  | { status: 'unreadable' }

/** Copy only each repository's own setup approvals. Repo-wide timestamps and other repos' hashes are not approvals of this script. */
export function companionSetupApprovalsFromTrust(
  trustedOrcaHooks: PersistedTrustedOrcaHooks | undefined
): CompanionMemberSetupApprovals {
  if (!trustedOrcaHooks) {
    return {}
  }
  const approvedSetupHashesByRepoId: Record<string, readonly string[]> = {}
  for (const repoId of Object.keys(trustedOrcaHooks)) {
    const hashes = approvedOrcaHookContentHashes(trustedOrcaHooks, repoId, 'setup')
    if (hashes.length > 0) {
      approvedSetupHashesByRepoId[repoId] = hashes
    }
  }
  return { approvedSetupHashesByRepoId }
}

function nameList(names: readonly string[]): string {
  const shown = names.slice(0, MAX_NAMED_SKIPPED_REPOS)
  const rest = names.length - shown.length
  const list = shown.join(', ')
  return rest > 0 ? `${list} and ${rest} more` : list
}

/** Create warning for linked repos whose setup did not run. Undefined when nothing was skipped. */
export function formatSkippedCompanionSetupWarning(
  skipped: readonly SkippedCompanionSetup[]
): string | undefined {
  if (skipped.length === 0) {
    return undefined
  }
  const sentences: string[] = []
  const unapproved = skipped.filter((entry) => entry.reason === 'not-approved')
  const unreadable = skipped.filter((entry) => entry.reason === 'unreadable')
  if (unapproved.length > 0) {
    const names = nameList(unapproved.map((entry) => entry.displayName))
    const subject =
      unapproved.length === 1
        ? `Setup for linked repository ${names} did not run`
        : `Setup for linked repositories ${names} did not run`
    const detail =
      unapproved.length === 1
        ? 'its orca.yaml setup script has not been approved for that repository'
        : 'their orca.yaml setup scripts have not been approved for those repositories'
    sentences.push(`${subject} because ${detail}.`)
  }
  if (unreadable.length > 0) {
    const names = nameList(unreadable.map((entry) => entry.displayName))
    const subject =
      unreadable.length === 1
        ? `Setup for linked repository ${names} did not run`
        : `Setup for linked repositories ${names} did not run`
    const detail =
      unreadable.length === 1
        ? 'its orca.yaml could not be read'
        : 'their orca.yaml files could not be read'
    sentences.push(`${subject} because ${detail}.`)
  }
  return sentences.join(' ')
}

function memberScriptApproved(
  repoId: string | undefined,
  contentHash: string,
  approvals: CompanionMemberSetupApprovals | undefined
): boolean {
  if (!repoId) {
    return false
  }
  return approvals?.approvedSetupHashesByRepoId?.[repoId]?.includes(contentHash) === true
}

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function sanitizeWindowsCmdEnvValue(value: string): string {
  return value.replaceAll(/["\r\n]/g, '').replaceAll('%', '%%')
}

function escapeWindowsCmdEchoText(value: string): string {
  return value.replaceAll(/([&|<>^%!])/g, '^$1').replaceAll(/[\r\n]/g, ' ')
}

function windowsCmdQuote(value: string): string {
  return `"${value.replaceAll(/["\r\n]/g, '').replaceAll('%', '%%')}"`
}

async function readCompanionSetupScript(checkoutPath: string): Promise<CompanionScriptRead> {
  try {
    const raw = await fs.readFile(path.join(checkoutPath, 'orca.yaml'), 'utf8')
    const script = parseOrcaYaml(raw)?.scripts?.setup?.trim()
    return script ? { status: 'script', script } : { status: 'none' }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    // ENOENT means this repository has no setup script. Any other failure is reported, not silently ignored.
    return code === 'ENOENT' ? { status: 'none' } : { status: 'unreadable' }
  }
}

/** Collect trust-checked `orca.yaml` setup scripts for companion primary git members. */
export async function resolveTrustedCompanionSetupSteps(args: {
  anchorRepo: WorkspaceHookOwner
  anchorCheckoutPath: string
  members: readonly TaskFolderMemberCheckout[]
  setupDecision: SetupDecision | undefined
  memberApprovals?: CompanionMemberSetupApprovals
  getRegisteredMemberRepo?: (repoId: string) => WorkspaceHookOwner | undefined
}): Promise<ResolveCompanionSetupResult> {
  if (args.setupDecision === 'skip') {
    return { steps: [], skipped: [] }
  }
  const anchorPolicy = resolveHookCommandSourcePolicy(
    args.anchorRepo.hookSettings?.commandSourcePolicy,
    { hasLocalScript: Boolean(args.anchorRepo.hookSettings?.scripts.setup?.trim()) }
  )
  if (anchorPolicy === 'local-only') {
    return { steps: [], skipped: [] }
  }

  const normalizedAnchor = path.resolve(args.anchorCheckoutPath)
  const steps: CompanionSetupStep[] = []
  const skipped: SkippedCompanionSetup[] = []

  for (const member of args.members) {
    if (member.kind !== 'git' || path.resolve(member.checkoutPath) === normalizedAnchor) {
      continue
    }
    const registeredRepo = member.repoId ? args.getRegisteredMemberRepo?.(member.repoId) : undefined
    if (registeredRepo) {
      const memberPolicy = resolveHookCommandSourcePolicy(
        registeredRepo.hookSettings?.commandSourcePolicy,
        { hasLocalScript: Boolean(registeredRepo.hookSettings?.scripts.setup?.trim()) }
      )
      if (memberPolicy === 'local-only') {
        continue
      }
    }

    const read = await readCompanionSetupScript(member.checkoutPath)
    if (read.status === 'none') {
      continue
    }
    if (read.status === 'unreadable') {
      skipped.push({ displayName: member.displayName, reason: 'unreadable' })
      continue
    }

    const contentHash = hashOrcaHookTrustContent(read.script)
    // The anchor's approval of the same command text is not approval of this checkout.
    if (!memberScriptApproved(member.repoId, contentHash, args.memberApprovals)) {
      skipped.push({ displayName: member.displayName, reason: 'not-approved' })
      continue
    }

    steps.push({
      memberId: member.memberId,
      displayName: member.displayName,
      sourcePath: member.sourcePath,
      checkoutPath: member.checkoutPath,
      script: read.script
    })
  }

  return { steps, skipped }
}

/** Combine an optional anchor setup script with companion repo setup scripts in one runner script. */
export function buildChainedTaskFolderSetupScript(args: {
  anchorScript: string | undefined
  companionSteps: readonly CompanionSetupStep[]
  platform?: NodeJS.Platform
}): string | undefined {
  const { anchorScript, companionSteps, platform = process.platform } = args
  if (companionSteps.length === 0) {
    return anchorScript
  }

  const blocks: string[] = []
  if (anchorScript?.trim()) {
    blocks.push(anchorScript)
  }

  for (const step of companionSteps) {
    if (platform === 'win32') {
      blocks.push(
        [
          `echo ==^> [${escapeWindowsCmdEchoText(step.displayName)}] Running setup script`,
          'setlocal',
          `pushd ${windowsCmdQuote(step.checkoutPath)} || exit /b 1`,
          `set "ORCA_ROOT_PATH=${sanitizeWindowsCmdEnvValue(step.sourcePath)}"`,
          `set "ORCA_WORKTREE_PATH=${sanitizeWindowsCmdEnvValue(step.checkoutPath)}"`,
          step.script,
          'popd',
          'endlocal'
        ].join('\r\n')
      )
    } else {
      blocks.push(
        [
          `printf '\\n==> [%s] Running setup script\\n' ${shellSingleQuote(step.displayName)}`,
          '(',
          `  cd ${shellSingleQuote(step.checkoutPath)} || exit 1`,
          `  export ORCA_ROOT_PATH=${shellSingleQuote(step.sourcePath)}`,
          `  export ORCA_WORKTREE_PATH=${shellSingleQuote(step.checkoutPath)}`,
          step.script,
          ')'
        ].join('\n')
      )
    }
  }

  return blocks.join(platform === 'win32' ? '\r\n' : '\n\n')
}
