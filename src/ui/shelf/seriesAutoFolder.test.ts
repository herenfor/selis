import { expect, it } from "vitest";
import { emptyOrganization, type LibraryOrganization } from "../libraryOrganization";
import { planSeriesAutoFolders } from "./seriesAutoFolder";
import type { ShelfEntry } from "./types";

const stamp = { deviceId: "d", counter: 1 };
const folder = (value: string) => ({ name: { value, stamp } });
const book = (contentHash: string, name = "夜航"): ShelfEntry => ({
  id: `id-${contentHash}`, contentHash, title: "夜航 第1卷", creator: "", fileName: "a.epub", fileSize: 1, coverMime: "",
  addedAtMs: 1, lastReadAtMs: 0, spineIndex: 0, page: 0, progressPct: 0, anchorIndex: null, anchorRatio: null, isNew: true,
  richMeta: { creators: [], series: { name, source: "epub3" } },
});
const plan = (hashes: string[], books: ShelfEntry[], org: LibraryOrganization = emptyOrganization()) =>
  planSeriesAutoFolders(hashes, books, org, () => "new");
const create = { type: "createFolder", folderId: "new", name: "夜航", parentId: null };
const move = { type: "moveBooks", contentHashes: ["a", "b"], folderId: "new" };
const skipped = { commands: [], folderCount: 0, bookCount: 0 };

it("does not create a folder for a single volume, even with duplicate rows", () => {
  expect(plan(["a", "a"], [book("a"), book("a")])).toEqual(skipped);
});

it("files two new volumes once and keeps the first imported spelling", () => {
  expect(plan(["b", "a"], [book("a"), book("b", " 夜 航 "), book("a")])).toEqual({
    commands: [{ ...create, name: "夜 航" }, move], folderCount: 1, bookCount: 2,
  });
});

it("files an earlier root volume with the new one, not unrelated series", () => {
  expect(plan(["b"], [book("a"), book("b"), book("c", "雪"), book("d", "雪")])).toEqual({
    commands: [create, move], folderCount: 1, bookCount: 2,
  });
});

it("uses a matching live root folder even for just one new volume", () => {
  const org = { ...emptyOrganization(), folders: { existing: folder("夜　航") } };
  expect(plan(["a"], [book("a")], org)).toEqual({
    commands: [{ ...move, folderId: "existing", contentHashes: ["a"] }], folderCount: 1, bookCount: 1,
  });
});

it("ignores nested and deleted folders and never counts or moves filed volumes", () => {
  const org = {
    ...emptyOrganization(),
    folders: { other: folder("其他"), child: { ...folder("夜航"), parentId: { value: "other", stamp } },
      gone: { ...folder("夜航"), deleted: stamp } },
    books: { c: { folderId: { value: "other", stamp } } },
  };
  expect(plan(["a"], [book("a"), book("c")], org)).toEqual(skipped);
  expect(plan(["c"], [book("a"), book("b"), book("c")], org)).toEqual(skipped);
  expect(plan(["a"], [book("a"), book("b"), book("c")], org).commands).toEqual([create, move]);
});

it("truncates at 40 Unicode code points and finds that folder again", () => {
  const name = "𠮷".repeat(40), long = name + "物语";
  expect(plan(["a"], [book("a", long), book("b", long)]).commands).toEqual([{ ...create, name }, move]);
  expect(plan(["c"], [book("c", long)], { ...emptyOrganization(), folders: { new: folder(name) } }).commands)
    .toEqual([{ ...move, contentHashes: ["c"] }]);
});

it("never infers series from titles when metadata is missing or blank", () => {
  expect(plan(["a", "b"], [{ ...book("a"), richMeta: undefined }, book("b", "  "), book("c"), book("d")])).toEqual(skipped);
});
