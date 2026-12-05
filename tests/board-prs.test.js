import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { findPrRefs, rememberRefs, checksOf, compactPr, branchPrs, repoFromRemote, repoFromGitConfig, folderKey, cardPrs, prKey } from "../mods/board/prs.js";

describe("board findPrRefs", () => {
  it("finds the ways people and agents write a PR", () => {
    const text = "OC | Review PR 262\nLooking at PR #278 and PR#12, then PR-9.\nSee pull request #44 and pull/45.";
    assert.deepEqual(findPrRefs(text).map((r) => r.n), [262, 278, 12, 9, 44, 45]);
    assert.ok(findPrRefs(text).every((r) => r.repo === null));
  });

  it("takes the repo from a full URL and doesn't count the URL twice", () => {
    assert.deepEqual(findPrRefs("opened https://github.com/Acme/Web-App/pull/990 for it"), [{ repo: "acme/web-app", n: 990 }]);
  });

  it("ignores numbers that aren't PR references", () => {
    assert.deepEqual(findPrRefs("issue #12, color #262, 3 PRs, npr 4, pull 5 times, PR 0"), []);
  });

  it("orders by the latest mention, once each", () => {
    assert.deepEqual(findPrRefs("PR 1 then PR 2 then PR 1 again").map((r) => r.n), [2, 1]);
  });
});

describe("board rememberRefs", () => {
  it("keeps the newest first, refreshes repeats and caps the list", () => {
    let list = rememberRefs([], [{ repo: "a/b", n: 1 }, { repo: "a/b", n: 2 }], 1000);
    assert.deepEqual(list.map((r) => r.n), [2, 1]);
    list = rememberRefs(list, [{ repo: "a/b", n: 1 }], 2000);
    assert.deepEqual(list.map((r) => r.n), [1, 2]);
    const many = Array.from({ length: 20 }, (_, i) => ({ repo: "a/b", n: i + 1 }));
    assert.equal(rememberRefs(list, many, 3000).length, 12);
  });

  it("returns the same list when the screen shows the same PRs again", () => {
    const list = rememberRefs([], [{ repo: "a/b", n: 1 }, { repo: "a/b", n: 2 }], 1000);
    assert.equal(rememberRefs(list, [{ repo: "a/b", n: 1 }, { repo: "a/b", n: 2 }], 5000), list);
    assert.equal(rememberRefs(list, [{ repo: "a/b", n: 2 }], 5000), list); // already newest
    assert.notEqual(rememberRefs(list, [{ repo: "a/b", n: 3 }], 5000), list);
  });

  it("drops references without a repo", () => {
    assert.deepEqual(rememberRefs([], [{ repo: null, n: 4 }], 1), []);
  });
});

describe("board PR details", () => {
  it("reads checks the way the Trees panel does", () => {
    assert.equal(checksOf([{ conclusion: "SUCCESS" }, { conclusion: "FAILURE" }]), "fail");
    assert.equal(checksOf([{ conclusion: "SUCCESS" }, { status: "IN_PROGRESS" }]), "pending");
    assert.equal(checksOf([{ conclusion: "SUCCESS" }, { conclusion: "SKIPPED" }]), "pass");
    assert.equal(checksOf([]), null);
  });

  it("compacts a gh record", () => {
    const pr = compactPr({ number: 7, title: "Fix", state: "OPEN", isDraft: true, url: "u", headRefName: "fix", reviewDecision: "APPROVED", statusCheckRollup: [{ conclusion: "SUCCESS" }] });
    assert.deepEqual(pr, { n: 7, title: "Fix", state: "draft", url: "u", checks: "pass", review: "approved", branch: "fix" });
    assert.equal(compactPr({ number: 8, state: "MERGED", statusCheckRollup: [{ conclusion: "FAILURE" }] }).checks, null);
  });

  it("maps branches to their PR, an open one over older closed ones", () => {
    const list = [
      { number: 30, headRefName: "feat", state: "CLOSED" },
      { number: 20, headRefName: "feat", state: "OPEN" },
      { number: 10, headRefName: "other", state: "MERGED" },
    ];
    assert.deepEqual(branchPrs(list, new Set(["feat", "main"])), { feat: 20 });
  });

  it("reads the GitHub repo from https and ssh remotes", () => {
    assert.equal(repoFromRemote("git@github.com:Acme/web.git"), "acme/web");
    assert.equal(repoFromRemote("https://github.com/acme/web"), "acme/web");
    assert.equal(repoFromRemote("https://gitlab.com/acme/web.git"), null);
  });
});

describe("board repoFromGitConfig", () => {
  it("prefers the remote gh set-default picked, then origin, then any GitHub remote", () => {
    const fork = "remote.origin.url git@github.com:me/web.git\nremote.upstream.url https://github.com/Acme/web.git\nremote.upstream.gh-resolved base";
    assert.equal(repoFromGitConfig(fork), "acme/web");
    assert.equal(repoFromGitConfig("remote.origin.url git@github.com:me/web.git"), "me/web");
    assert.equal(repoFromGitConfig("remote.origin.url git@gitlab.com:me/web.git\nremote.gh.url https://github.com/me/web"), "me/web");
    assert.equal(repoFromGitConfig(""), null);
  });
});

describe("board cardPrs", () => {
  const store = {
    folders: { [folderKey(null, "/w/app")]: "acme/web" },
    branches: { "acme/web": { feat: 20 } },
    prs: { [prKey("acme/web", 20)]: { n: 20, state: "open" }, [prKey("acme/web", 5)]: { n: 5, state: "merged" } },
    mentions: {
      t1: [{ repo: "acme/web", n: 5, at: 10 }],
      t2: [{ repo: "acme/web", n: 20, at: 30 }, { repo: "acme/api", n: 3, at: 20 }],
    },
  };

  it("puts the branch PR first, then mentions newest first, merging one that is both", () => {
    const pills = cardPrs({ folder: folderKey(null, "/w/app"), branch: "feat", agents: ["t1", "t2"] }, store);
    assert.deepEqual(pills.map((p) => [p.n, p.branch, p.chat]), [[20, true, true], [3, false, true], [5, false, true]]);
    assert.equal(pills[0].pr.state, "open");
    assert.equal(pills[1].pr, null); // not fetched yet
  });

  it("leaves out a mentioned number GitHub has no PR for", () => {
    const pills = cardPrs({ folder: folderKey(null, "/w/app"), branch: null, agents: ["t2"] }, { ...store, missing: [prKey("acme/api", 3)] });
    assert.deepEqual(pills.map((p) => p.n), [20]);
  });

  it("shows nothing for a folder outside GitHub without mentions", () => {
    assert.deepEqual(cardPrs({ folder: folderKey(null, "/tmp"), branch: "feat", agents: [] }, store), []);
    assert.deepEqual(cardPrs({ folder: folderKey("vps", "/w/app"), branch: null, agents: ["t9"] }, undefined), []);
  });
});
