import path from "node:path";
import * as core from "@actions/core";
import * as github from "@actions/github";
import type { Changeset } from "@changesets/types";
import { writeChangeset } from "@changesets/write";
import { exec } from "tinyexec";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitHub } from "./github.ts";
import { runPublish, runVersion } from "./run.ts";
import { gitdir } from "./test-utils.ts";

vi.mock("@actions/github", () => ({
  context: {
    repo: {
      owner: "changesets",
      repo: "action",
    },
    ref: "refs/heads/some-branch",
    sha: "xeac7",
  },
  getOctokit: () => ({
    rest: mockedGithubMethods,
    graphql: mockedGraphql,
    paginate: mockedPaginate,
  }),
}));
vi.mock("@actions/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@actions/core")>()),
  error: vi.fn(),
  notice: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("@changesets/ghcommit");

let mockedGithubMethods = {
  pulls: {
    create: vi.fn(),
    list: vi.fn(),
    update: vi.fn(),
  },
  repos: {
    createRelease: vi.fn(),
  },
};
let mockedGraphql = vi.fn();
let mockedPaginate = vi.fn();

const nodeModulesDir = path.join(import.meta.dirname, "..", "node_modules");

function createSimpleProjectFixture() {
  return gitdir({
    node_modules: (api) => api.symlink(nodeModulesDir, "junction"),
    ".changeset/config.json": JSON.stringify({}),
    "packages/pkg-a/package.json": JSON.stringify({
      name: "changesets-dev-simple-project-pkg-a",
      version: "1.0.0",
      dependencies: {
        "changesets-dev-simple-project-pkg-b": "1.0.0",
      },
    }),
    "packages/pkg-b/package.json": JSON.stringify({
      name: "changesets-dev-simple-project-pkg-b",
      version: "1.0.0",
    }),
    "package.json": JSON.stringify({
      name: "simple-project",
      version: "1.0.0",
      private: true,
      workspaces: ["packages/*"],
    }),
    "package-lock.json": "",
  });
}

function createIgnoredPackageFixture() {
  return gitdir({
    node_modules: (api) => api.symlink(nodeModulesDir, "junction"),
    ".changeset/config.json": JSON.stringify({
      ignore: ["changesets-dev-ignored-package-pkg-a"],
    }),
    "packages/pkg-a/package.json": JSON.stringify({
      name: "changesets-dev-ignored-package-pkg-a",
      version: "1.0.0",
      dependencies: {
        "changesets-dev-ignored-package-pkg-b": "1.0.0",
      },
    }),
    "packages/pkg-b/package.json": JSON.stringify({
      name: "changesets-dev-ignored-package-pkg-b",
      version: "1.0.0",
    }),
    "package.json": JSON.stringify({
      name: "ignored-package",
      version: "1.0.0",
      private: true,
      workspaces: ["packages/*"],
    }),
    "package-lock.json": "",
  });
}

const writeChangesets = (changesets: Changeset[], cwd: string) => {
  return Promise.all(changesets.map((commit) => writeChangeset(commit, cwd)));
};

const createGithub = (cwd: string) =>
  new GitHub({
    cwd,
    githubToken: "@@GITHUB_TOKEN",
    pushWithGitCli: false,
  });

async function updateGithubContext(cwd: string) {
  const head = await exec("git", ["rev-parse", "HEAD"], {
    nodeOptions: { cwd },
  });
  github.context.sha = head.stdout.trim();
}

function resetGithubContext() {
  github.context.sha = "xeac7";
}

beforeEach(() => {
  vi.clearAllMocks();
  resetGithubContext();
});

afterEach(() => {
  vi.unstubAllEnvs();
  mockedGithubMethods.pulls.list.mockReset();
  mockedPaginate.mockReset();
});

describe("publish", () => {
  it("warns when a custom publish script does not create the output file", async () => {
    await using fixture = await createSimpleProjectFixture();
    const cwd = fixture.path;
    await updateGithubContext(cwd);
    vi.stubEnv("RUNNER_TEMP", cwd);

    const result = await runPublish({
      script: 'node -e "void 0"',
      github: createGithub(cwd),
      createGithubReleases: true,
      pushGitTags: true,
      cwd,
    });

    expect(result).toEqual({ published: false, exitCode: 0 });
    expect(core.warning).toHaveBeenCalledWith(
      expect.stringContaining(
        "GitHub releases and git tags cannot be created without this output",
      ),
    );
  });

  it("throws when the built-in publish command does not create the output file", async () => {
    await using fixture = await gitdir({
      "node_modules/@bsgames/exm-changesets/package.json": JSON.stringify({
        name: "@bsgames/exm-changesets",
        type: "module",
        exports: { "./cli": "./bin.js" },
      }),
      "node_modules/@bsgames/exm-changesets/bin.js": "",
      "package.json": JSON.stringify({
        name: "simple-project",
        version: "1.0.0",
      }),
      "package-lock.json": "",
    });
    const cwd = fixture.path;
    await updateGithubContext(cwd);
    vi.stubEnv("RUNNER_TEMP", cwd);

    await expect(
      runPublish({
        github: createGithub(cwd),
        createGithubReleases: true,
        pushGitTags: true,
        cwd,
      }),
    ).rejects.toThrow("Failed to read changesets output at");
  });
});

describe("version", () => {
  it("creates simple PR", async () => {
    await using fixture = await createSimpleProjectFixture();
    const cwd = fixture.path;
    await updateGithubContext(cwd);

    mockedGithubMethods.pulls.list.mockImplementationOnce(() => ({ data: [] }));

    mockedGithubMethods.pulls.create.mockImplementationOnce(() => ({
      data: { number: 123 },
    }));

    await writeChangesets(
      [
        {
          releases: [
            {
              name: "changesets-dev-simple-project-pkg-a",
              type: "minor",
            },
            {
              name: "changesets-dev-simple-project-pkg-b",
              type: "minor",
            },
          ],
          summary: "Awesome feature",
        },
      ],
      cwd,
    );

    await runVersion({
      github: createGithub(cwd),
      cwd,
    });

    expect(mockedGithubMethods.pulls.create.mock.calls[0]).toMatchSnapshot();
  });

  it('creates a draft PR when prDraft is "create"', async () => {
    await using fixture = await createSimpleProjectFixture();
    const cwd = fixture.path;
    await updateGithubContext(cwd);

    mockedGithubMethods.pulls.list.mockImplementationOnce(() => ({ data: [] }));

    mockedGithubMethods.pulls.create.mockImplementationOnce(() => ({
      data: { number: 123 },
    }));

    await writeChangesets(
      [
        {
          releases: [
            {
              name: "changesets-dev-simple-project-pkg-a",
              type: "minor",
            },
          ],
          summary: "Awesome feature",
        },
      ],
      cwd,
    );

    await runVersion({
      github: createGithub(cwd),
      cwd,
      prDraft: "create",
    });

    expect(mockedGithubMethods.pulls.create.mock.calls[0]).toMatchSnapshot();
  });

  it("only includes bumped packages in the PR body", async () => {
    await using fixture = await createSimpleProjectFixture();
    const cwd = fixture.path;
    await updateGithubContext(cwd);

    mockedGithubMethods.pulls.list.mockImplementationOnce(() => ({ data: [] }));

    mockedGithubMethods.pulls.create.mockImplementationOnce(() => ({
      data: { number: 123 },
    }));

    await writeChangesets(
      [
        {
          releases: [
            {
              name: "changesets-dev-simple-project-pkg-a",
              type: "minor",
            },
          ],
          summary: "Awesome feature",
        },
      ],
      cwd,
    );

    await runVersion({
      github: createGithub(cwd),
      cwd,
    });

    expect(mockedGithubMethods.pulls.create.mock.calls[0]).toMatchSnapshot();
  });

  it("doesn't include ignored package that got a dependency update in the PR body", async () => {
    await using fixture = await createIgnoredPackageFixture();
    const cwd = fixture.path;
    await updateGithubContext(cwd);

    mockedGithubMethods.pulls.list.mockImplementationOnce(() => ({ data: [] }));

    mockedGithubMethods.pulls.create.mockImplementationOnce(() => ({
      data: { number: 123 },
    }));

    await writeChangesets(
      [
        {
          releases: [
            {
              name: "changesets-dev-ignored-package-pkg-b",
              type: "minor",
            },
          ],
          summary: "Awesome feature",
        },
      ],
      cwd,
    );

    await runVersion({
      github: createGithub(cwd),
      cwd,
    });

    expect(mockedGithubMethods.pulls.create.mock.calls[0]).toMatchSnapshot();
  });

  it("does not include changelog entries if full message exceeds size limit", async () => {
    await using fixture = await createSimpleProjectFixture();
    const cwd = fixture.path;
    await updateGithubContext(cwd);

    mockedGithubMethods.pulls.list.mockImplementationOnce(() => ({ data: [] }));

    mockedGithubMethods.pulls.create.mockImplementationOnce(() => ({
      data: { number: 123 },
    }));

    await writeChangesets(
      [
        {
          releases: [
            {
              name: "changesets-dev-simple-project-pkg-a",
              type: "minor",
            },
          ],
          summary: `# Non manus superum

## Nec cornibus aequa numinis multo onerosior adde

Lorem markdownum undas consumpserat malas, nec est lupus; memorant gentisque ab
limine auctore. Eatque et promptu deficit, quam videtur aequa est **faciat**,
locus. Potentia deus habebat pia quam qui coniuge frater, tibi habent fertque
viribus. E et cognoscere arcus, lacus aut sic pro crimina fuit tum **auxilium**
dictis, qua, in.

In modo. Nomen illa membra.

> Corpora gratissima parens montibus tum coeperat qua remulus caelum Helenamque?
> Non poenae modulatur Amathunta in concita superi, procerum pariter rapto cornu
> munera. Perrhaebum parvo manus contingere, morari, spes per totiens ut
> dividite proculcat facit, visa.

Adspicit sequitur diffamatamque superi Phoebo qua quin lammina utque: per? Exit
decus aut hac inpia, seducta mirantia extremo. Vidi pedes vetus. Saturnius
fluminis divesque vulnere aquis parce lapsis rabie si visa fulmineis.
`,
        },
      ],
      cwd,
    );

    await runVersion({
      github: createGithub(cwd),
      cwd,
      prBodyMaxCharacters: 1000,
    });

    expect(mockedGithubMethods.pulls.create.mock.calls[0]).toMatchSnapshot();
    expect(mockedGithubMethods.pulls.create.mock.calls[0][0].body).toMatch(
      /The changelog information of each package has been omitted from this message/,
    );
  });

  it("does not include any release information if a message with simplified release info exceeds size limit", async () => {
    await using fixture = await createSimpleProjectFixture();
    const cwd = fixture.path;
    await updateGithubContext(cwd);

    mockedGithubMethods.pulls.list.mockImplementationOnce(() => ({ data: [] }));

    mockedGithubMethods.pulls.create.mockImplementationOnce(() => ({
      data: { number: 123 },
    }));

    await writeChangesets(
      [
        {
          releases: [
            {
              name: "changesets-dev-simple-project-pkg-a",
              type: "minor",
            },
          ],
          summary: `# Non manus superum

## Nec cornibus aequa numinis multo onerosior adde

Lorem markdownum undas consumpserat malas, nec est lupus; memorant gentisque ab
limine auctore. Eatque et promptu deficit, quam videtur aequa est **faciat**,
locus. Potentia deus habebat pia quam qui coniuge frater, tibi habent fertque
viribus. E et cognoscere arcus, lacus aut sic pro crimina fuit tum **auxilium**
dictis, qua, in.

In modo. Nomen illa membra.

> Corpora gratissima parens montibus tum coeperat qua remulus caelum Helenamque?
> Non poenae modulatur Amathunta in concita superi, procerum pariter rapto cornu
> munera. Perrhaebum parvo manus contingere, morari, spes per totiens ut
> dividite proculcat facit, visa.

Adspicit sequitur diffamatamque superi Phoebo qua quin lammina utque: per? Exit
decus aut hac inpia, seducta mirantia extremo. Vidi pedes vetus. Saturnius
fluminis divesque vulnere aquis parce lapsis rabie si visa fulmineis.
`,
        },
      ],
      cwd,
    );

    await runVersion({
      github: createGithub(cwd),
      cwd,
      prBodyMaxCharacters: 500,
    });

    expect(mockedGithubMethods.pulls.create.mock.calls[0]).toMatchSnapshot();
    expect(mockedGithubMethods.pulls.create.mock.calls[0][0].body).toMatch(
      /All release information have been omitted from this message, as the content exceeds the size limit/,
    );
  });

  it('updates an existing PR via GraphQL without converting it to draft when prDraft is "create"', async () => {
    await using fixture = await createSimpleProjectFixture();
    const cwd = fixture.path;
    await updateGithubContext(cwd);

    mockedGithubMethods.pulls.list.mockImplementationOnce(() => ({
      data: [{ number: 123, node_id: "PR_kwDOA" }],
    }));

    await writeChangesets(
      [
        {
          releases: [
            {
              name: "changesets-dev-simple-project-pkg-a",
              type: "minor",
            },
          ],
          summary: "Awesome feature",
        },
      ],
      cwd,
    );

    await runVersion({
      github: createGithub(cwd),
      cwd,
      prDraft: "create",
    });

    expect(mockedGraphql.mock.calls[0]).toMatchSnapshot();
  });

  it('updates an existing PR via GraphQL and converts it to draft when prDraft is "always"', async () => {
    await using fixture = await createSimpleProjectFixture();
    const cwd = fixture.path;
    await updateGithubContext(cwd);

    mockedGithubMethods.pulls.list.mockImplementationOnce(() => ({
      data: [{ number: 123, node_id: "PR_kwDOA" }],
    }));

    await writeChangesets(
      [
        {
          releases: [
            {
              name: "changesets-dev-simple-project-pkg-a",
              type: "minor",
            },
          ],
          summary: "Awesome feature",
        },
      ],
      cwd,
    );

    await runVersion({
      github: createGithub(cwd),
      cwd,
      prDraft: "always",
    });

    expect(mockedGraphql.mock.calls[0]).toMatchSnapshot();
  });
});

describe("Gitea and Forgejo version pull requests", () => {
  it.each([
    ["GITEA_ACTIONS", false],
    ["GITEA_ACTIONS", true],
    ["FORGEJO_ACTIONS", false],
    ["FORGEJO_ACTIONS", true],
  ] as const)(
    "updates the matching version PR through REST when %s is set (draft: %s)",
    async (platform, draft) => {
      /// @case A second release finds unrelated open PRs and an existing version PR on Gitea or Forgejo.
      /// @expect The matching head/base PR is updated through REST; no duplicate PR or GraphQL request is created.
      vi.stubEnv(platform, "true");
      await using fixture = await createSimpleProjectFixture();
      const cwd = fixture.path;
      await updateGithubContext(cwd);
      const requests = [
        {
          number: 99,
          node_id: "PR_fork",
          head: {
            ref: "changeset-release/some-branch",
            repo: { full_name: "another-owner/fork" },
          },
          base: { ref: "some-branch" },
        },
        {
          number: 98,
          node_id: "PR_other_base",
          head: {
            ref: "changeset-release/some-branch",
            repo: { full_name: "changesets/action" },
          },
          base: { ref: "another-branch" },
        },
        {
          number: 123,
          node_id: "PR_version",
          title: draft ? "WIP: Version Packages" : "Version Packages",
          draft,
          head: {
            ref: "changeset-release/some-branch",
            repo: { full_name: "changesets/action" },
          },
          base: { ref: "some-branch" },
        },
      ];
      mockedGithubMethods.pulls.list.mockResolvedValueOnce({ data: requests });
      mockedPaginate.mockResolvedValueOnce(requests);
      await writeChangesets(
        [
          {
            releases: [
              { name: "changesets-dev-simple-project-pkg-a", type: "patch" },
            ],
            summary: "EXM release",
          },
        ],
        cwd,
      );

      const result = await runVersion({
        github: createGithub(cwd),
        cwd,
        hasPublishScript: true,
      });

      expect(result).toEqual({ pullRequestNumber: 123 });
      expect(mockedPaginate).toHaveBeenCalledWith(
        mockedGithubMethods.pulls.list,
        {
          owner: "changesets",
          repo: "action",
          state: "open",
        },
      );
      expect(mockedGithubMethods.pulls.update).toHaveBeenCalledWith({
        owner: "changesets",
        repo: "action",
        pull_number: 123,
        title: draft ? "WIP: Version Packages" : "Version Packages",
        body: expect.stringContaining("published to EXM automatically"),
        state: "open",
      });
      expect(mockedGithubMethods.pulls.create).not.toHaveBeenCalled();
      expect(mockedGraphql).not.toHaveBeenCalled();
    },
  );

  it.each(["always", "create"] as const)(
    "rejects unsupported Gitea pr-draft %s before changing the branch",
    async (prDraft) => {
      /// @case A Gitea workflow requests the GitHub-specific draft option.
      /// @expect The action fails explicitly before versioning or sending API requests.
      vi.stubEnv("GITEA_ACTIONS", "true");
      await using fixture = await createSimpleProjectFixture();
      const cwd = fixture.path;
      const before = await exec("git", ["rev-parse", "HEAD"], {
        nodeOptions: { cwd },
      });

      await expect(
        runVersion({ github: createGithub(cwd), cwd, prDraft }),
      ).rejects.toThrow("Gitea/Forgejo do not support pr-draft");

      const after = await exec("git", ["rev-parse", "HEAD"], {
        nodeOptions: { cwd },
      });
      expect(after.stdout).toBe(before.stdout);
      expect(mockedPaginate).not.toHaveBeenCalled();
      expect(mockedGithubMethods.pulls.create).not.toHaveBeenCalled();
      expect(mockedGithubMethods.pulls.update).not.toHaveBeenCalled();
    },
  );
});
