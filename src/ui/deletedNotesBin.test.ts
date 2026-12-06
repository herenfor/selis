import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createReactDomHarness } from "../test/reactDomHarness";
import { DELETED_NOTES_PER_BOOK, useDeletedNotes, withDeletedNote, withoutDeletedNote } from "./deletedNotesBin";
import { SHELF_SPACES, type ShelfSpaceSnapshot } from "./shelfSpaces";
import type { ReaderNote } from "./notes";

const note = (id: string): ReaderNote => ({
  id, spineIndex: 0, chapterPath: "c1.xhtml", startTextOffset: 0, endTextOffset: 4,
  startTextSnippet: "abcd", endTextSnippet: "abcd", selectedText: "abcd", content: "",
  createdAtMs: 1, updatedAtMs: 1,
});

describe("recently deleted notes", () => {
  it("isolates private deletes by unlock, including a delete that finishes after locking", async () => {
    const dom = createReactDomHarness();
    const open = vi.fn(() => { throw new DOMException("Blocked", "SecurityError"); });
    const getItem = vi.fn(() => JSON.stringify(withDeletedNote({}, "book", note("public"), 1)));
    vi.stubGlobal("indexedDB", { open });
    vi.stubGlobal("localStorage", { getItem });
    let api!: ReturnType<typeof useDeletedNotes>;
    function Host({ shelf }: { shelf: ShelfSpaceSnapshot }) {
      api = useDeletedNotes("book", shelf);
      return null;
    }
    const ids = () => api.deletedNotes.map(({ note }) => note.id);
    const unlocked = { space: SHELF_SPACES.private, token: "first" };
    const library = { space: SHELF_SPACES.library, token: null };
    try {
      await dom.render(createElement(Host, { shelf: unlocked }));
      const privateDelete = api.rememberDeleted;
      await dom.run(() => { privateDelete("book", note("secret")); privateDelete("book", note("restored")); });
      await dom.run(() => api.forgetDeleted("book", "restored"));
      expect(ids()).toEqual(["secret"]);
      expect(open).not.toHaveBeenCalled();
      expect(getItem).not.toHaveBeenCalled();

      await dom.render(createElement(Host, { shelf: library }));
      await dom.run(() => privateDelete("book", note("late")));
      expect(ids()).toEqual(["public"]);
      await dom.render(createElement(Host, { shelf: { ...unlocked, token: "second" } }));
      expect(ids()).toEqual([]);
      await dom.render(createElement(Host, { shelf: library }));
      expect(ids()).toEqual(["public"]);
    } finally { await dom.dispose(); }
  });

  it("keeps the newest ten per book, newest first", () => {
    let bin = {};
    for (let i = 0; i < DELETED_NOTES_PER_BOOK + 3; i++) bin = withDeletedNote(bin, "book", note(`n${i}`), i);
    const ids = (bin as Record<string, { note: ReaderNote }[]>).book.map((item) => item.note.id);
    expect(ids).toHaveLength(DELETED_NOTES_PER_BOOK);
    expect(ids[0]).toBe("n12");
    expect(ids.at(-1)).toBe("n3");
  });

  it("keeps books apart and drops a book's entry when its last note is restored", () => {
    let bin = withDeletedNote({}, "a", note("x"), 1);
    bin = withDeletedNote(bin, "b", note("y"), 2);
    expect(Object.keys(bin)).toEqual(["a", "b"]);
    const same = withoutDeletedNote(bin, "a", "missing");
    expect(same).toBe(bin);
    bin = withoutDeletedNote(bin, "a", "x");
    expect(Object.keys(bin)).toEqual(["b"]);
  });

  it("forgets the books untouched longest once too many are remembered", () => {
    let bin = {};
    for (let i = 0; i < 45; i++) bin = withDeletedNote(bin, `book${i}`, note("n"), i);
    const books = Object.keys(bin);
    expect(books).toHaveLength(40);
    expect(books[0]).toBe("book5");
    expect(books.at(-1)).toBe("book44");
  });
});
