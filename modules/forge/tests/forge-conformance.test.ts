import type { CapabilityObservation, CapabilityStatus } from "../../testing/index.ts";
import type { Forge, PullRequest } from "../index.ts";
import { expect, it } from "vitest";
import { GitHubForge } from "../adapters.ts";
import { PortError } from "../../platform/index.ts";
import type { RepoConfig } from "../../config/index.ts";
import { SimForge } from "../../../sim/doubles/sim-forge.ts";
import { verifyAdapterConformance } from "../../testing/index.ts";

type ReadonlyPullRequest = Readonly<PullRequest>;

interface ConformanceHarness {
  readonly failNext: () => void;
  readonly forge: Forge;
  readonly open: (pr: ReadonlyPullRequest) => void;
}

interface CapabilityProbe {
  readonly capability: string;
  readonly run: (make: () => ConformanceHarness) => Promise<boolean>;
}

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const PR_SEVEN = 7;
const PR_NINE = 9;
const REPO: RepoConfig = { bases: {}, forge: "github", name: "x", path: "/repo", remote: "origin" };

const PR_ONE: PullRequest = {
  author: "alice",
  base: "feature-1",
  crossRepository: false,
  head: "feature-2",
  number: PR_SEVEN,
  url: "https://example.invalid/pr/7",
};

const PR_TWO: PullRequest = {
  author: "bob",
  base: "main",
  crossRepository: false,
  head: "feature-3",
  number: PR_NINE,
  url: "https://example.invalid/pr/9",
};

function makeSimHarness(): ConformanceHarness {
  const sim = new SimForge();
  return {
    failNext: () => {
      sim.failNext();
    },
    forge: sim,
    open: (pr) => {
      const created = sim.openPullRequest({
        author: pr.author,
        base: pr.base,
        crossRepository: pr.crossRepository,
        head: pr.head,
      });
      created.number = pr.number;
      created.url = pr.url;
    },
  };
}

function serializePullRequests(prs: readonly ReadonlyPullRequest[]): string {
  return JSON.stringify(
    prs.map((pr) => ({
      author: { login: pr.author },
      baseRefName: pr.base,
      headRefName: pr.head,
      isCrossRepository: pr.crossRepository,
      number: pr.number,
      url: pr.url,
    })),
  );
}

function makeGitHubHarness(): ConformanceHarness {
  const prs: ReadonlyPullRequest[] = [];
  let shouldFail = false;
  const forge = new GitHubForge(async () => {
    if (shouldFail) {
      shouldFail = false;
      return { code: ONE, stderr: "gh failed", stdout: "" };
    }
    return { code: ZERO, stderr: "", stdout: serializePullRequests(prs) };
  });
  return {
    failNext: () => {
      shouldFail = true;
    },
    forge,
    open: (pr) => {
      prs.push(pr);
    },
  };
}

function samePullRequestMeta(left: ReadonlyPullRequest, right: ReadonlyPullRequest): boolean {
  return left.number === right.number && left.url === right.url && left.author === right.author;
}

function samePullRequestRefs(left: ReadonlyPullRequest, right: ReadonlyPullRequest): boolean {
  return left.head === right.head && left.base === right.base && left.crossRepository === right.crossRepository;
}

function samePullRequest(left: ReadonlyPullRequest | undefined, right: ReadonlyPullRequest): boolean {
  if (!left) {
    return false;
  }
  return samePullRequestMeta(left, right) && samePullRequestRefs(left, right);
}

const CAPABILITY_PROBES: readonly CapabilityProbe[] = [
  {
    capability: "empty_pull_request_list",
    run: async (make) => {
      const harness = make();
      const prs = await harness.forge.listOpenPullRequests(REPO);
      return prs.length === ZERO;
    },
  },
  {
    capability: "list_open_pull_requests",
    run: async (make) => {
      const harness = make();
      harness.open(PR_ONE);
      harness.open(PR_TWO);
      const prs = await harness.forge.listOpenPullRequests(REPO);
      return prs.length === TWO && samePullRequest(prs[ZERO], PR_ONE) && samePullRequest(prs[ONE], PR_TWO);
    },
  },
  {
    capability: "flag_cross_repository_pr",
    run: async (make) => {
      const harness = make();
      const forkPr: PullRequest = { ...PR_ONE, crossRepository: true };
      harness.open(forkPr);
      const prs = await harness.forge.listOpenPullRequests(REPO);
      return prs.length === ONE && samePullRequest(prs[ZERO], forkPr);
    },
  },
  {
    capability: "surface_port_error",
    run: async (make) => {
      const harness = make();
      harness.failNext();
      try {
        await harness.forge.listOpenPullRequests(REPO);
        return false;
      } catch (error: unknown) {
        return error instanceof PortError;
      }
    },
  },
];

function toStatus(passed: boolean): CapabilityStatus {
  if (passed) {
    return "pass";
  }
  return "fail";
}

async function observeAdapter(make: () => ConformanceHarness): Promise<readonly CapabilityObservation[]> {
  const observations = await Promise.all(
    CAPABILITY_PROBES.map(async (probe) => ({
      capability: probe.capability,
      status: toStatus(await probe.run(make)),
    })),
  );
  return observations;
}

it(
  "proves capability parity between SimForge and GitHubForge with zero undocumented or stale diffs",
  { timeout: 5000 },
  async () => {
    expect.hasAssertions();

    const simObservations = await observeAdapter(makeSimHarness);
    const githubObservations = await observeAdapter(makeGitHubHarness);

    expect(
      verifyAdapterConformance({ adapter: "SimForge", declaredDiffs: {}, observations: simObservations }),
    ).toStrictEqual([]);
    expect(
      verifyAdapterConformance({ adapter: "GitHubForge", declaredDiffs: {}, observations: githubObservations }),
    ).toStrictEqual([]);
    expect(simObservations).toStrictEqual(githubObservations);
  },
);
