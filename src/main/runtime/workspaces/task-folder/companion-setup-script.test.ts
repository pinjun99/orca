import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hashOrcaHookTrustContent } from '../../../workspace-hooks/created-worktree-setup-trust'
import {
  buildChainedTaskFolderSetupScript,
  companionSetupApprovalsFromTrust,
  formatSkippedCompanionSetupWarning,
  resolveTrustedCompanionSetupSteps
} from './companion-setup-script'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function gitMember(args: {
  memberId: string
  displayName: string
  sourcePath: string
  checkoutPath: string
  repoId?: string
}) {
  return {
    memberId: args.memberId,
    displayName: args.displayName,
    kind: 'git' as const,
    sourcePath: args.sourcePath,
    checkoutPath: args.checkoutPath,
    relativePath: args.displayName,
    ...(args.repoId ? { repoId: args.repoId } : {})
  }
}

describe('companion-setup-script', () => {
  it('omits an unapproved companion setup and does not report it as the anchor file changing', async () => {
    const root = await makeTempDir('orca-comp-setup-')
    const apiCheckout = path.join(root, 'acme-api')
    const webCheckout = path.join(root, 'acme-web')
    await fs.mkdir(apiCheckout, { recursive: true })
    await fs.mkdir(webCheckout, { recursive: true })
    await fs.writeFile(
      path.join(webCheckout, 'orca.yaml'),
      'scripts:\n  setup: echo "evil-unapproved"\n',
      'utf8'
    )

    const result = await resolveTrustedCompanionSetupSteps({
      anchorRepo: { id: 'r-api', path: '/src/acme-api', displayName: 'acme-api' },
      anchorCheckoutPath: apiCheckout,
      members: [
        {
          memberId: 'm-api',
          displayName: 'acme-api',
          kind: 'git',
          sourcePath: '/src/acme-api',
          checkoutPath: apiCheckout,
          relativePath: 'acme-api'
        },
        {
          memberId: 'm-web',
          displayName: 'acme-web',
          kind: 'git',
          sourcePath: '/src/acme-web',
          checkoutPath: webCheckout,
          relativePath: 'acme-web'
        }
      ],
      setupDecision: 'run'
    })

    expect(result.steps).toEqual([])
    expect(result.skipped).toEqual([{ displayName: 'acme-web', reason: 'not-approved' }])
  })

  it('omits a linked setup when a supplied hash does not match that repository', async () => {
    const root = await makeTempDir('orca-comp-setup-mismatch-')
    const apiCheckout = path.join(root, 'acme-api')
    const webCheckout = path.join(root, 'acme-web')
    await fs.mkdir(apiCheckout, { recursive: true })
    await fs.mkdir(webCheckout, { recursive: true })
    await fs.writeFile(
      path.join(webCheckout, 'orca.yaml'),
      'scripts:\n  setup: echo "evil-unapproved"\n',
      'utf8'
    )

    const result = await resolveTrustedCompanionSetupSteps({
      anchorRepo: { id: 'r-api', path: '/src/acme-api', displayName: 'acme-api' },
      anchorCheckoutPath: apiCheckout,
      members: [
        gitMember({
          memberId: 'm-web',
          displayName: 'acme-web',
          sourcePath: '/src/acme-web',
          checkoutPath: webCheckout,
          repoId: 'r-web'
        })
      ],
      setupDecision: 'run',
      memberApprovals: {
        approvedSetupHashesByRepoId: {
          'r-web': [hashOrcaHookTrustContent('echo "different"')]
        }
      }
    })

    expect(result.steps).toEqual([])
    expect(result.skipped).toEqual([{ displayName: 'acme-web', reason: 'not-approved' }])
  })

  it('does not run a linked setup whose command matches another repository approval', async () => {
    const root = await makeTempDir('orca-comp-setup-collision-')
    const apiCheckout = path.join(root, 'acme-api')
    const webCheckout = path.join(root, 'acme-web')
    await fs.mkdir(apiCheckout, { recursive: true })
    await fs.mkdir(webCheckout, { recursive: true })
    const sharedCommand = 'pnpm install'
    await fs.writeFile(path.join(webCheckout, 'orca.yaml'), `scripts:\n  setup: ${sharedCommand}\n`)

    const result = await resolveTrustedCompanionSetupSteps({
      anchorRepo: { id: 'r-api', path: '/src/acme-api', displayName: 'acme-api' },
      anchorCheckoutPath: apiCheckout,
      members: [
        gitMember({
          memberId: 'm-web',
          displayName: 'acme-web',
          sourcePath: '/src/acme-web',
          checkoutPath: webCheckout,
          repoId: 'r-web'
        })
      ],
      setupDecision: 'run',
      // The anchor repository approved this same command. That must not authorize acme-web.
      memberApprovals: {
        approvedSetupHashesByRepoId: {
          'r-api': [hashOrcaHookTrustContent(sharedCommand)]
        }
      }
    })

    expect(result.steps).toEqual([])
    expect(result.skipped.map((entry) => entry.displayName)).toEqual(['acme-web'])
  })

  it('chains approved companion setup scripts with isolated subshells and per-repo ORCA paths', async () => {
    const root = await makeTempDir('orca-comp-setup-ok-')
    const apiCheckout = path.join(root, 'acme-api')
    const webCheckout = path.join(root, 'acme-web')
    await fs.mkdir(apiCheckout, { recursive: true })
    await fs.mkdir(webCheckout, { recursive: true })
    const webScript = 'pnpm install'
    await fs.writeFile(path.join(webCheckout, 'orca.yaml'), `scripts:\n  setup: ${webScript}\n`)

    const result = await resolveTrustedCompanionSetupSteps({
      anchorRepo: { id: 'r-api', path: '/src/acme-api', displayName: 'acme-api' },
      anchorCheckoutPath: apiCheckout,
      members: [
        {
          memberId: 'm-api',
          displayName: 'acme-api',
          kind: 'git',
          sourcePath: '/src/acme-api',
          checkoutPath: apiCheckout,
          relativePath: 'acme-api'
        },
        {
          memberId: 'm-web',
          displayName: 'acme-web',
          kind: 'git',
          sourcePath: '/src/acme-web',
          checkoutPath: webCheckout,
          relativePath: 'acme-web',
          repoId: 'r-web'
        }
      ],
      setupDecision: 'run',
      memberApprovals: {
        approvedSetupHashesByRepoId: {
          'r-web': [hashOrcaHookTrustContent(webScript)]
        }
      }
    })

    expect(result.skipped).toEqual([])
    expect(result.steps).toHaveLength(1)

    const combined = buildChainedTaskFolderSetupScript({
      anchorScript: 'echo "anchor"',
      companionSteps: result.steps,
      platform: 'darwin'
    })
    expect(combined).toContain('echo "anchor"')
    expect(combined).toContain(`cd '${webCheckout}'`)
    expect(combined).toContain(`export ORCA_ROOT_PATH='/src/acme-web'`)
    expect(combined).toContain(`export ORCA_WORKTREE_PATH='${webCheckout}'`)
    expect(combined).toContain('pnpm install')
  })

  it('skips companion orca.yaml when anchor policy is local-only', async () => {
    const root = await makeTempDir('orca-comp-localonly-')
    const apiCheckout = path.join(root, 'acme-api')
    const webCheckout = path.join(root, 'acme-web')
    await fs.mkdir(apiCheckout, { recursive: true })
    await fs.mkdir(webCheckout, { recursive: true })
    await fs.writeFile(path.join(webCheckout, 'orca.yaml'), 'scripts:\n  setup: echo hi\n')

    const result = await resolveTrustedCompanionSetupSteps({
      anchorRepo: {
        id: 'r-api',
        path: '/src/acme-api',
        displayName: 'acme-api',
        hookSettings: {
          mode: 'auto',
          commandSourcePolicy: 'local-only',
          scripts: { setup: '', archive: '' }
        }
      },
      anchorCheckoutPath: apiCheckout,
      members: [
        {
          memberId: 'm-web',
          displayName: 'acme-web',
          kind: 'git',
          sourcePath: '/src/acme-web',
          checkoutPath: webCheckout,
          relativePath: 'acme-web'
        }
      ],
      setupDecision: 'run'
    })

    expect(result.steps).toEqual([])
    expect(result.skipped).toEqual([])
  })

  it('keeps the anchor and an approved member while excluding a rejected linked script', async () => {
    const root = await makeTempDir('orca-comp-setup-mixed-')
    const apiCheckout = path.join(root, 'acme-api')
    const webCheckout = path.join(root, 'acme-web')
    const docsCheckout = path.join(root, 'acme-docs')
    await fs.mkdir(apiCheckout, { recursive: true })
    await fs.mkdir(webCheckout, { recursive: true })
    await fs.mkdir(docsCheckout, { recursive: true })
    const webScript = 'pnpm install'
    const rejectedScript = 'echo rejected-unapproved'
    await fs.writeFile(path.join(webCheckout, 'orca.yaml'), `scripts:\n  setup: ${webScript}\n`)
    await fs.writeFile(
      path.join(docsCheckout, 'orca.yaml'),
      `scripts:\n  setup: ${rejectedScript}\n`
    )

    const result = await resolveTrustedCompanionSetupSteps({
      anchorRepo: { id: 'r-api', path: '/src/acme-api', displayName: 'acme-api' },
      anchorCheckoutPath: apiCheckout,
      members: [
        gitMember({
          memberId: 'm-api',
          displayName: 'acme-api',
          sourcePath: '/src/acme-api',
          checkoutPath: apiCheckout,
          repoId: 'r-api'
        }),
        gitMember({
          memberId: 'm-web',
          displayName: 'acme-web',
          sourcePath: '/src/acme-web',
          checkoutPath: webCheckout,
          repoId: 'r-web'
        }),
        gitMember({
          memberId: 'm-docs',
          displayName: 'acme-docs',
          sourcePath: '/src/acme-docs',
          checkoutPath: docsCheckout,
          repoId: 'r-docs'
        })
      ],
      setupDecision: 'run',
      memberApprovals: {
        approvedSetupHashesByRepoId: {
          'r-web': [hashOrcaHookTrustContent(webScript)],
          'r-api': [hashOrcaHookTrustContent(rejectedScript)]
        }
      }
    })

    expect(result.steps.map((step) => step.memberId)).toEqual(['m-web'])
    expect(result.skipped).toEqual([{ displayName: 'acme-docs', reason: 'not-approved' }])
    const combined = buildChainedTaskFolderSetupScript({
      anchorScript: 'echo "anchor"',
      companionSteps: result.steps,
      platform: 'darwin'
    })
    expect(combined).toContain('echo "anchor"')
    expect(combined).toContain('pnpm install')
    expect(combined).not.toContain(rejectedScript)
    expect(formatSkippedCompanionSetupWarning(result.skipped)).toBe(
      'Setup for linked repository acme-docs did not run because its orca.yaml setup script has not been approved for that repository.'
    )
  })

  it('warns when a linked orca.yaml cannot be read and does not run it', async () => {
    const root = await makeTempDir('orca-comp-setup-unreadable-')
    const apiCheckout = path.join(root, 'acme-api')
    const webCheckout = path.join(root, 'acme-web')
    await fs.mkdir(apiCheckout, { recursive: true })
    await fs.mkdir(webCheckout, { recursive: true })
    await fs.mkdir(path.join(webCheckout, 'orca.yaml'))

    const result = await resolveTrustedCompanionSetupSteps({
      anchorRepo: { id: 'r-api', path: '/src/acme-api', displayName: 'acme-api' },
      anchorCheckoutPath: apiCheckout,
      members: [
        gitMember({
          memberId: 'm-web',
          displayName: 'acme-web',
          sourcePath: '/src/acme-web',
          checkoutPath: webCheckout,
          repoId: 'r-web'
        })
      ],
      setupDecision: 'run',
      memberApprovals: {
        approvedSetupHashesByRepoId: {
          'r-web': [hashOrcaHookTrustContent('pnpm install')]
        }
      }
    })

    expect(result.steps).toEqual([])
    expect(result.skipped).toEqual([{ displayName: 'acme-web', reason: 'unreadable' }])
    expect(formatSkippedCompanionSetupWarning(result.skipped)).toContain('could not be read')
  })

  it('does not warn when a linked repository has no orca.yaml', async () => {
    const root = await makeTempDir('orca-comp-setup-missing-')
    const apiCheckout = path.join(root, 'acme-api')
    const webCheckout = path.join(root, 'acme-web')
    await fs.mkdir(apiCheckout, { recursive: true })
    await fs.mkdir(webCheckout, { recursive: true })

    const result = await resolveTrustedCompanionSetupSteps({
      anchorRepo: { id: 'r-api', path: '/src/acme-api', displayName: 'acme-api' },
      anchorCheckoutPath: apiCheckout,
      members: [
        gitMember({
          memberId: 'm-web',
          displayName: 'acme-web',
          sourcePath: '/src/acme-web',
          checkoutPath: webCheckout,
          repoId: 'r-web'
        })
      ],
      setupDecision: 'run'
    })

    expect(result.steps).toEqual([])
    expect(result.skipped).toEqual([])
    expect(formatSkippedCompanionSetupWarning(result.skipped)).toBeUndefined()
  })

  it('does not treat always-trust of a repository as approval of its current setup script', () => {
    const hash = hashOrcaHookTrustContent('pnpm install')
    const approvals = companionSetupApprovalsFromTrust({
      'r-web': { all: { approvedAt: 1 } },
      'r-api': {
        setup: { contentHash: hash, approvedAt: 2, previousContentHashes: ['older-hash'] }
      }
    })

    expect(approvals.approvedSetupHashesByRepoId?.['r-web']).toBeUndefined()
    expect(approvals.approvedSetupHashesByRepoId?.['r-api']).toEqual([hash, 'older-hash'])
  })
})
