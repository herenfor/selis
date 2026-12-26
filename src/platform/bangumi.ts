import { invoke } from "@tauri-apps/api/core";
import type { BangumiCollectionType } from "../core/bookReview/types";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface BangumiConfigDto {
  connected: boolean;
  tokenHint: string | null;
  username: string | null;
  nickname: string | null;
  avatarUrl: string | null;
}

export interface BangumiBookItem {
  id: number;
  name: string;
  nameCn: string;
  date: string | null;
  image: string | null;
  score: number | null;
  scoreTotal: number | null;
  rank: number | null;
  summary: string | null;
  volumes: number | null;
}

export interface BangumiUserCollection {
  subjectId: number;
  collectionType: BangumiCollectionType;
  rate: number;
  comment: string;
  tags: string[];
  volStatus: number | null;
  private: boolean;
  updatedAt: string | null;
}

export interface BangumiSubjectCollectionDto {
  subject: BangumiBookItem;
  collection: BangumiUserCollection | null;
}

export interface PushBangumiCollectionInput {
  subjectId: number;
  collectionType: BangumiCollectionType;
  rate: number;
  comment: string;
  tags: string[];
  volStatus?: number | null;
  private: boolean;
}

const DISCONNECTED_CONFIG: BangumiConfigDto = {
  connected: false,
  tokenHint: null,
  username: null,
  nickname: null,
  avatarUrl: null,
};

export function isBangumiSupported(): boolean {
  return isTauriRuntime();
}

export async function getBangumiConfig(): Promise<BangumiConfigDto> {
  if (!isTauriRuntime()) return DISCONNECTED_CONFIG;
  return invoke<BangumiConfigDto>("bangumi_get_config");
}

export async function saveBangumiToken(token: string): Promise<BangumiConfigDto> {
  if (!isTauriRuntime()) throw new Error("unsupported-runtime");
  return invoke<BangumiConfigDto>("bangumi_save_token", { token });
}

export async function clearBangumiToken(): Promise<BangumiConfigDto> {
  if (!isTauriRuntime()) return DISCONNECTED_CONFIG;
  return invoke<BangumiConfigDto>("bangumi_clear_token");
}

export async function verifyBangumiToken(): Promise<BangumiConfigDto> {
  if (!isTauriRuntime()) throw new Error("unsupported-runtime");
  return invoke<BangumiConfigDto>("bangumi_verify_token");
}

export async function searchBangumiBooks(
  keyword: string,
  limit = 10,
): Promise<BangumiBookItem[]> {
  if (!isTauriRuntime()) throw new Error("unsupported-runtime");
  return invoke<BangumiBookItem[]>("bangumi_search_books", { keyword, limit });
}

export async function getBangumiSubjectCollection(
  subjectId: number,
): Promise<BangumiSubjectCollectionDto> {
  if (!isTauriRuntime()) throw new Error("unsupported-runtime");
  return invoke<BangumiSubjectCollectionDto>("bangumi_get_subject_collection", { subjectId });
}

export async function pushBangumiCollection(
  input: PushBangumiCollectionInput,
): Promise<void> {
  if (!isTauriRuntime()) throw new Error("unsupported-runtime");
  await invoke<void>("bangumi_push_collection", { input });
}
