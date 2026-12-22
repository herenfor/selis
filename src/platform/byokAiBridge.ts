import { Channel, invoke } from "@tauri-apps/api/core";

/** Native Tauri bridge for BYOK AI configuration, model listing, and SSE streaming. */

export function invokeByokAiGetConfig<T>(): Promise<T> {
  return invoke<T>("byok_ai_get_config");
}

export function invokeByokAiSaveConfig<T>(input: Record<string, unknown>): Promise<T> {
  return invoke<T>("byok_ai_save_config", { input });
}

export function invokeByokAiClearApiKey<T>(): Promise<T> {
  return invoke<T>("byok_ai_clear_api_key");
}

export function invokeByokAiTestConnection(): Promise<string> {
  return invoke<string>("byok_ai_test_connection");
}

export function invokeByokAiListModels(): Promise<string[]> {
  return invoke<string[]>("byok_ai_list_models");
}

export function invokeByokAiCancelChat(requestId: string): Promise<void> {
  return invoke<void>("byok_ai_cancel_chat", { requestId });
}

export function createByokAiStreamChannel(): Channel<string> {
  return new Channel<string>();
}

export function invokeByokAiStreamChat(
  input: Record<string, unknown>,
  onChunk: Channel<string>,
): Promise<void> {
  return invoke<void>("byok_ai_stream_chat", { input, onChunk });
}
