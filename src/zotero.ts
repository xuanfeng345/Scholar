export interface ZoteroConnection {
  state: "connected" | "offline" | "disabled" | "legacy" | "unsupported";
  message: string;
  api_version: string | null;
  schema_version: string | null;
  server_id: string | null;
  read_only: boolean;
}
export interface ZoteroAttachment {
  key: string;
  title: string;
  paper_id: string | null;
  detached: boolean;
  managed_copy: boolean;
}
export interface ZoteroItem {
  key: string;
  title: string;
  authors: string;
  year: string;
  doi: string;
  abstract_text: string;
  tags: string[];
  collections: string[];
  attachments: ZoteroAttachment[];
  missing: boolean;
}
export interface ZoteroCollection {
  key: string;
  name: string;
  parent: string | null;
}
export interface ZoteroSnapshot {
  server_id: string | null;
  library_id: string;
  items: ZoteroItem[];
  collections: ZoteroCollection[];
  last_sync: number;
}
export const emptyZotero: ZoteroSnapshot = {
  server_id: null,
  library_id: "users/0",
  items: [],
  collections: [],
  last_sync: 0,
};

export function collectionPath(
  collection: ZoteroCollection,
  collections: ZoteroCollection[],
): string {
  const names = [collection.name];
  const seen = new Set([collection.key]);
  let parent = collection.parent;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const found = collections.find((c) => c.key === parent);
    if (!found) break;
    names.unshift(found.name);
    parent = found.parent;
  }
  return names.join(" / ");
}
export function inCollection(
  item: ZoteroItem,
  selected: string,
  collections: ZoteroCollection[],
): boolean {
  if (!selected) return true;
  return item.collections.some((key) => {
    const seen = new Set<string>();
    while (key && !seen.has(key)) {
      if (key === selected) return true;
      seen.add(key);
      key = collections.find((c) => c.key === key)?.parent ?? "";
    }
    return false;
  });
}
