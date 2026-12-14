import {
  codePointCount, effectiveFolderChildren, effectiveFolderId, generateFolderId, MAX_FOLDER_NAME_CODE_POINTS, validContentHash,
  type LibraryOrganization, type OrganizationCommand,
} from "../libraryOrganization";
import { normalizeSeriesName } from "./bookMetaDisplay";
import type { ShelfEntry } from "./types";

export function planSeriesAutoFolders(
  importedHashes: readonly string[],
  allEntries: readonly ShelfEntry[],
  organization: LibraryOrganization,
  generateId = generateFolderId,
): { commands: OrganizationCommand[]; folderCount: number; bookCount: number } {
  const root = new Map<string, string>();
  for (const entry of allEntries) {
    const hash = entry.contentHash ?? (validContentHash(entry.id) ? entry.id : null);
    const name = entry.richMeta?.series?.name.trim();
    if (hash && name && effectiveFolderId(organization, hash) === null) root.set(hash, name);
  }

  // Only a new volume can trigger filing. Keep its spelling, not the normalized key.
  const groups = new Map<string, { name: string; members: string[] }>();
  for (const hash of importedHashes) {
    const name = root.get(hash);
    if (!name) continue;
    const key = normalizeSeriesName(name);
    if (key && !groups.has(key)) groups.set(key, { name, members: [] });
  }
  if (!groups.size) return { commands: [], folderCount: 0, bookCount: 0 };
  for (const [hash, name] of root) groups.get(normalizeSeriesName(name))?.members.push(hash);

  const folders = new Map(effectiveFolderChildren(organization, null).map(id =>
    [normalizeSeriesName(organization.folders[id].name.value), id]));
  const commands: OrganizationCommand[] = [];
  let folderCount = 0, bookCount = 0;
  for (const group of groups.values()) {
    const name = codePointCount(group.name) > MAX_FOLDER_NAME_CODE_POINTS
      ? Array.from(group.name).slice(0, MAX_FOLDER_NAME_CODE_POINTS).join("").trimEnd() : group.name;
    let folderId = folders.get(normalizeSeriesName(name));
    if (!folderId) {
      if (group.members.length < 2) continue;
      folderId = generateId();
      folders.set(normalizeSeriesName(name), folderId);
      commands.push({ type: "createFolder", folderId, name, parentId: null });
    }
    commands.push({ type: "moveBooks", contentHashes: group.members, folderId });
    folderCount++;
    bookCount += group.members.length;
  }
  return { commands, folderCount, bookCount };
}
