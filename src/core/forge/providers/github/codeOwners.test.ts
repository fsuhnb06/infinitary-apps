import { describe, expect, it } from "vitest";
import { codeOwnersFor, parseCodeOwners } from "./codeOwners";

/**
 * INF-8759 piece 2: before the click, the merge card names who marking the
 * crew's draft ready would ask. GitHub asks a pull request's code owners
 * then, so the app reads them from the CODEOWNERS file the way GitHub does.
 * The fixture is GitHub's own example file from "About code owners",
 * trimmed to the rules these cases reach.
 */
const GITHUB_EXAMPLE = `# This is a comment.
# Each line is a file pattern followed by one or more owners.

# These owners will be the default owners for everything in
# the repo. Unless a later match takes precedence,
# @global-owner1 and @global-owner2 will be requested for
# review when someone opens a pull request.
*       @global-owner1 @global-owner2

# Order is important; the last matching pattern takes the most
# precedence. When someone opens a pull request that only
# modifies JS files, only @js-owner and not the global
# owner(s) will be requested for a review.
*.js    @js-owner #This is an inline comment.

# You can also use email addresses if you prefer. They'll be
# used to look up users just like we do for commit author
# emails.
*.go docs@example.com

# Teams can be specified as code owners as well.
*.txt @octo-org/octocats

# In this example, @doctocat owns any files in the build/logs
# directory at the root of the repository and any of its
# subdirectories.
/build/logs/ @doctocat

# The \`docs/*\` pattern will match files like
# \`docs/getting-started.md\` but not further nested files like
# \`docs/build-app/troubleshooting.md\`.
docs/*  docs@example.com

# In this example, @octocat owns any file in an apps directory
# anywhere in your repository.
apps/ @octocat

# In this example, @doctocat owns any file in the \`/docs\`
# directory in the root of your repository and any of its
# subdirectories.
/docs/ @doctocat

# In this example, any change inside the \`/scripts\` directory
# will require approval from @doctocat or @octocat.
/scripts/ @doctocat @octocat

# In this example, @octocat owns any file in a \`/logs\` directory such as
# \`/build/logs\`, \`/scripts/logs\`, and \`/deeply/nested/logs\`. Any changes
# in a \`/logs\` directory will require approval from @octocat.
**/logs @octocat

# In this example, @octocat owns any file in the \`/apps\`
# directory in the root of your repository except for the \`/apps/github\`
# subdirectory, as its owners are left empty. Without an owner, changes
# to \`apps/github\` can be made with the approval of any user who has
# write access to the repository.
/apps/ @octocat
/apps/github

# In this example, @octocat owns any file in the \`/apps\`
# directory in the root of your repository except for the \`/apps/github\`
# subdirectory, as this subdirectory has its own owner @doctocat
/apps/ @octocat
/apps/github @doctocat
`;

const rules = parseCodeOwners(GITHUB_EXAMPLE);
const ownersOf = (file: string, author?: string) =>
  codeOwnersFor(rules, [file], author).map((owner) => owner.name);

describe("who GitHub asks as code owners, read from a CODEOWNERS file", () => {
  it("takes the last rule that matches each file, as GitHub's example says", () => {
    expect(ownersOf("README.md")).toEqual(["global-owner1", "global-owner2"]);
    expect(ownersOf("src/app.js")).toEqual(["js-owner"]);
    expect(ownersOf("notes/list.txt")).toEqual(["octo-org/octocats"]);
    expect(ownersOf("scripts/release.sh")).toEqual(["doctocat", "octocat"]);
    expect(ownersOf("deeply/nested/logs/today.log")).toEqual(["octocat"]);
    expect(ownersOf("apps/github/main.ts")).toEqual(["doctocat"]);
    expect(ownersOf("apps/web/main.ts")).toEqual(["octocat"]);
  });

  it("names no one for a file whose last rule has only an email owner or none", () => {
    expect(ownersOf("cmd/main.go")).toEqual([]);
  });

  it("keeps a folder rule to the files inside it and a lone star to that folder's own files", () => {
    expect(ownersOf("docs/getting-started.md")).toEqual(["doctocat"]);
    // `/build/logs/` and `**/logs` both match; the later `**/logs` wins.
    expect(ownersOf("build/logs/out.log")).toEqual(["octocat"]);
    // `apps/` with no leading slash matches an apps folder at any depth.
    expect(ownersOf("tools/apps/run.py")).toEqual(["octocat"]);
  });

  it("marks teams and code owners, names each once and leaves out the author", () => {
    expect(codeOwnersFor(rules, ["src/app.js", "lib/b.js", "notes/a.txt"])).toEqual([
      { name: "js-owner", codeOwner: true },
      { name: "octo-org/octocats", team: true, codeOwner: true },
    ]);
    expect(ownersOf("scripts/release.sh", "DocTocat")).toEqual(["octocat"]);
  });

  it("skips a line in syntax GitHub ignores rather than guess its owners", () => {
    const skipped = parseCodeOwners("*.md @docs\n!README.md @nobody\n[Bb]uild/ @builders\n");
    expect(codeOwnersFor(skipped, ["README.md", "build/x"]).map((o) => o.name)).toEqual(["docs"]);
  });
});
